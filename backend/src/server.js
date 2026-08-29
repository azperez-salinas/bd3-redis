import cors from "cors"; // habilita que el frontend (otro origen/puerto) pueda llamar a esta API
import express from "express"; // framework HTTP para definir las rutas
import { createClient } from "redis"; // cliente de Redis
import { pool } from "./db.js"; // pool de conexiones a Postgres

const app = express();
const port = process.env.PORT || 3000;
const redisUrl = process.env.REDIS_URL || "redis://localhost:6379"; // en Docker viene de docker-compose.yml

app.use(cors());
app.use(express.json()); // parsea el body de los POST como JSON (request.body)

//Generamos una conexion a redis que usaremos para hacer llamadas
const redisClient = createClient({
  url: redisUrl,
});

// Si Redis se cae o hay un error de red, lo logueamos en vez de que el
// proceso explote sin explicacion
redisClient.on("error", (error) => {
  console.error("Redis error:", error.message);
});

// Hay que conectar explicitamente antes de poder usar el cliente (node-redis v4)
await redisClient.connect();

app.get("/health", async (_request, response) => {
  const health = { backend: "ok", redis: "unhealthy", postgres: "unhealthy" };

  // Chequeos independientes: si uno falla, igual queremos ver el estado del otro
  try {
    const redisReply = await redisClient.ping();
    health.redis = redisReply === "PONG" ? "healthy" : "unhealthy";
  } catch (error) {
    health.redis = `unhealthy: ${error.message}`;
  }

  try {
    await pool.query("SELECT 1");
    health.postgres = "healthy";
  } catch (error) {
    health.postgres = `unhealthy: ${error.message}`;
  }

  response.json(health);
});

// TTL bajo a proposito: en un sistema real conviene minutos, pero aca lo
// dejamos corto para que se vean cache misses seguido mientras se prueba la app
const PRODUCTS_CACHE_TTL_SECONDS = 20;
const PROMOTION_TTL_SECONDS = 30;
const PROMOTION_KEY = "promotion:active";
const TOP_PRODUCTS_KEY = "products:top";

// Normaliza un producto (venga de Postgres o de un HASH de Redis, donde todo
// se guarda como string) al mismo shape con los numeros como numeros
function toProduct({ id, name, price, stock }) {
  return { id: Number(id), name, price: Number(price), stock: Number(stock) };
}

// Cachea UN producto puntual en su HASH product:{id}, con TTL corto (a
// proposito) para que se vean misses individuales seguido.
async function cacheProduct(product) {
  await redisClient.hSet(`product:${product.id}`, {
    id: product.id,
    name: product.name,
    price: product.price,
    stock: product.stock,
  });
  await redisClient.expire(`product:${product.id}`, PRODUCTS_CACHE_TTL_SECONDS);
  await redisClient.sAdd("products:all", String(product.id));
}

// Registra en Redis que un producto puntual falto en cache, para mostrarlo
// en la pestaña "Visualizar Redis" del frontend.
async function registerMiss(name) {
  await redisClient.incr("cache:misses");
  await redisClient.set(
    "cache:last_miss",
    JSON.stringify({ missingProducts: [name], at: new Date().toISOString() }),
  );
}

// Cache-aside de UN producto: hit si su HASH sigue en Redis, miss si hay que
// reconstruirlo desde Postgres. Se llama por cada producto de un pedido al
// confirmarlo, asi el cache va creciendo a medida que se interactua con la
// app (comprando) y no de una sola vez al listar todo el catalogo.
async function getOrRefreshProduct(id) {
  const hash = await redisClient.hGetAll(`product:${id}`);
  if (Object.keys(hash).length > 0) {
    await redisClient.incr("cache:hits");
    return toProduct(hash);
  }

  const { rows } = await pool.query(
    "SELECT id, name, price, stock FROM products WHERE id = $1",
    [id],
  );
  if (rows.length === 0) return null;

  const product = toProduct(rows[0]);
  await cacheProduct(product);
  await registerMiss(product.name);
  return product;
}

// Listado del menu para mostrar en pantalla: se consulta directo a Postgres,
// sin pasar por Redis. Mirar el menu no es "interactuar" con el cache; lo que
// llena el cache es confirmar un pedido (ver getOrRefreshProduct en /orders).
app.get("/products", async (_request, response) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, name, price, stock FROM products ORDER BY id",
    );
    response.json({ products: rows.map(toProduct) });
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// No hay login: el frontend usa esto para armar un selector de "que usuario soy"
// y despues mandar ese userId en /orders. Sin cache en Redis porque es una tabla
// chica que casi no cambia, no vale la pena el cache-aside para esto.
app.get("/users", async (_request, response) => {
  try {
    const { rows } = await pool.query("SELECT id, name FROM users ORDER BY id");
    response.json({ users: rows });
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// TTL de la reserva "pendiente": si el cliente no la marca a procesar antes
// de que pase esto, la orden se pierde de verdad (abandono de compra).
const DEFAULT_ORDER_TTL_SECONDS = 30;

// TTL de una orden ya en cocina: a diferencia de "pendiente", esto NO es una
// reserva. Es solo cuanto vive en cache. Si vence, se va de memoria pero la
// orden sigue existiendo en Postgres (ver getOrRefreshCocinaOrder).
const KITCHEN_ORDER_TTL_SECONDS = 30;

// Trae una orden desde Redis (order:{id}) junto con su TTL restante.
// Devuelve null si ya no existe (fue procesada del todo o expiro).
async function getOrder(orderId) {
  const hash = await redisClient.hGetAll(`order:${orderId}`);
  if (Object.keys(hash).length === 0) return null;

  const ttl = await redisClient.ttl(`order:${orderId}`);
  return {
    id: Number(hash.id),
    userId: Number(hash.userId),
    items: JSON.parse(hash.items),
    status: hash.status,
    ttl,
  };
}

// Reconstruye una orden desde Postgres (orders + order_items). Uso interno,
// compartido por las dos funciones de abajo.
async function fetchOrderFromDb(orderId) {
  const orderResult = await pool.query(
    "SELECT id, user_id, status FROM orders WHERE id = $1",
    [orderId],
  );
  if (orderResult.rows.length === 0) return null;

  const itemsResult = await pool.query(
    "SELECT product_id, quantity FROM order_items WHERE order_id = $1",
    [orderId],
  );
  const items = itemsResult.rows.map((row) => ({
    productId: row.product_id,
    quantity: row.quantity,
  }));

  const order = orderResult.rows[0];
  return { id: order.id, userId: order.user_id, status: order.status, items };
}

// SOLO LECTURA, para mostrar la cola de cocina en pantalla (listado + polling
// de la pestaña Redis). Si el TTL de la orden ya vencio en Redis, la lee de
// Postgres para poder mostrarla igual, pero NO la vuelve a cachear ni cuenta
// hit/miss: mirar la cola no es "procesarla".
async function getCocinaOrderForDisplay(orderId) {
  const cached = await getOrder(orderId);
  if (cached) return cached;

  const order = await fetchOrderFromDb(orderId);
  if (!order) return null;

  return { ...order, ttl: -2 }; // -2 = no esta cacheada ahora mismo (convencion de Redis)
}

// Cache-aside REAL de una orden de cocina: se llama unicamente al procesarla
// (tomar siguiente pedido). Ahi si cuenta hit/miss y repone el cache si hacia
// falta. Separado de getCocinaOrderForDisplay para que solo lo que "interactua"
// con la orden mueva los contadores, no el simple hecho de mirarla.
async function getOrRefreshCocinaOrder(orderId) {
  const wasCached = await redisClient.exists(`order:${orderId}`);
  await redisClient.incr(wasCached ? "cache:hits" : "cache:misses");

  const cached = await getOrder(orderId);
  if (cached) return cached;

  const order = await fetchOrderFromDb(orderId);
  if (!order) return null;

  await redisClient.hSet(`order:${orderId}`, {
    id: String(order.id),
    userId: String(order.userId),
    items: JSON.stringify(order.items),
    status: order.status,
  });
  await redisClient.expire(`order:${orderId}`, KITCHEN_ORDER_TTL_SECONDS);

  return { ...order, ttl: KITCHEN_ORDER_TTL_SECONDS };
}

// Limpieza de expirados : saca de la lista de keys los orderIds cuyo order:{id} ya expiro en Redis,
// y los marca "expired" en Postgres
async function pruneExpired(listKey, orderIds) {
  const aliveIds = [];

  for (const orderId of orderIds) {
    const exists = await redisClient.exists(`order:${orderId}`);
    if (exists) {
      aliveIds.push(orderId); // sigue viva, se mantiene en la lista
    } else {
      // vencio el TTL: se saca de la cola y se marca como abandonada en Postgres
      await redisClient.lRem(listKey, 0, orderId);
      await pool.query("UPDATE orders SET status = 'expired' WHERE id = $1", [
        orderId,
      ]);
    }
  }

  return aliveIds;
}

// Crea una orden: se persiste en postgres  y despues se
// carga en Redis con su TTL y se encola en queue:pendientes:{userId}
app.post("/orders", async (request, response) => {
  const {
    userId,
    items,
    ttlSeconds = DEFAULT_ORDER_TTL_SECONDS,
  } = request.body;

  if (!userId || !Array.isArray(items) || items.length === 0) {
    return response
      .status(400)
      .json({ message: "userId e items son requeridos" });
  }

  // Cache-aside por cada producto del pedido: aca es donde el cache de
  // Redis realmente se usa e incrementa hits/misses, no al listar el menu.
  for (const item of items) {
    await getOrRefreshProduct(item.productId);
  }

  const client = await pool.connect(); //genera una conexion momentanea a la bd
  try {
    await client.query("BEGIN"); // arranca la transaccion: nada se guarda todavia

    // INSERT de la orden en si. RETURNING id nos da el id autogenerado sin
    // hacer un SELECT aparte. Los $1/$2 son parametrizados para evitar SQL injection.
    const orderResult = await client.query(
      "INSERT INTO orders (user_id, status, ttl_seconds) VALUES ($1, 'pending', $2) RETURNING id",
      [userId, ttlSeconds],
    );
    const orderId = orderResult.rows[0].id;

    // Un INSERT por cada producto pedido, en la tabla que relaciona orders con products
    for (const item of items) {
      await client.query(
        "INSERT INTO order_items (order_id, product_id, quantity) VALUES ($1, $2, $3)",
        [orderId, item.productId, item.quantity],
      );
    }

    await client.query("COMMIT"); // confirma la orden + sus items de forma atomica

    // Ahora se replica en Redis: HASH con los datos de la orden...
    await redisClient.hSet(`order:${orderId}`, {
      id: String(orderId),
      userId: String(userId),
      items: JSON.stringify(items),
      status: "pending",
    });
    await redisClient.expire(`order:${orderId}`, ttlSeconds); // ...con su TTL de reserva...
    await redisClient.rPush(`queue:pendientes:${userId}`, String(orderId)); // ...y se encola FIFO

    response.status(201).json(await getOrder(orderId));
  } catch (error) {
    await client.query("ROLLBACK"); // si algo fallo, se deshace la orden y sus items
    response.status(500).json({ message: error.message });
  } finally {
    client.release(); // devuelve la conexion al pool si o si, haya fallado o no
  }
});

// Cola FIFO del usuario: ordenes propias que todavia no marco "a procesar"
app.get("/orders/pending/:userId", async (request, response) => {
  const listKey = `queue:pendientes:${request.params.userId}`;

  try {
    const ids = await redisClient.lRange(listKey, 0, -1);
    const aliveIds = await pruneExpired(listKey, ids);
    const orders = await Promise.all(aliveIds.map(getOrder));

    response.json({ orders });
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// Mueve una orden de queue:pendientes:{userId} a la cola general queue:cocina
app.post("/orders/:id/procesar", async (request, response) => {
  const orderId = request.params.id;

  try {
    const order = await getOrder(orderId);
    if (!order || order.status !== "pending") {
      return response
        .status(404)
        .json({ message: "Orden no encontrada, ya procesada o expirada" });
    }

    await redisClient.lRem(`queue:pendientes:${order.userId}`, 0, orderId); // sale de pendientes
    await redisClient.hSet(`order:${orderId}`, "status", "processing");
    // Nuevo TTL de cocina (30s): ya no es el TTL de "reserva". Si vence, la
    // orden se va de memoria pero sigue en Postgres, no se pierde de verdad
    // (ver getOrRefreshCocinaOrder, que la repone en Redis al pedirla de nuevo).
    await redisClient.expire(`order:${orderId}`, KITCHEN_ORDER_TTL_SECONDS);
    await redisClient.rPush("queue:cocina", orderId); // entra a la cola de cocina
    await pool.query("UPDATE orders SET status = 'processing' WHERE id = $1", [
      orderId,
    ]); // se refleja en Postgres tambien

    response.json(await getOrder(orderId));
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// Cola FIFO general de cocina: ordenes de todos los usuarios, en orden de llegada.
// Aca NO se usa pruneExpired: que una orden salga de Redis por TTL no la saca
// de la cola, solo implica que hay que reponerla desde Postgres (cache-aside).
// Usa la version de solo lectura: mirar la cola no debe contar hit/miss.
app.get("/orders/kitchen", async (_request, response) => {
  const listKey = "queue:cocina";

  try {
    const ids = await redisClient.lRange(listKey, 0, -1);
    const orders = (
      await Promise.all(ids.map(getCocinaOrderForDisplay))
    ).filter(Boolean);

    response.json({ orders });
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// Cocina toma la orden mas vieja de la cola (FIFO) y la marca como terminada
app.post("/orders/kitchen/next", async (_request, response) => {
  try {
    const orderId = await redisClient.lPop("queue:cocina");
    if (!orderId) {
      return response
        .status(404)
        .json({ message: "No hay ordenes en la cola de cocina" });
    }

    // getOrRefreshCocinaOrder ya cuenta el hit/miss internamente (justo aca,
    // al procesar de verdad) y repone el cache desde Postgres si hacia falta
    const order = await getOrRefreshCocinaOrder(orderId);
    await redisClient.del(`order:${orderId}`);
    await pool.query("UPDATE orders SET status = 'done' WHERE id = $1", [
      orderId,
    ]);

    response.json(order);
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// Endpoint de solo lectura para la pestaña "Visualizar Redis" del frontend.
// El front hace polling cada 2s: no hay push real desde Redis, pero como
// refleja el estado actual en cada llamada, en pantalla se ve "en vivo".
app.get("/redis/debug", async (_request, response) => {
  try {
    const [
      hits,
      misses,
      lastMissRaw,
      cocinaIds,
      pendientesKeys,
      allKeys,
      activePromotion,
      topProducts,
    ] = await Promise.all([
      redisClient.get("cache:hits"),
      redisClient.get("cache:misses"),
      redisClient.get("cache:last_miss"),
      redisClient.lRange("queue:cocina", 0, -1),
      redisClient.keys("queue:pendientes:*"),
      redisClient.keys("*"),
      getActivePromotion(),
      getTopProducts(),
    ]);

    // Solo lectura: mostrar esta pestaña de debug no debe reponer el cache
    // ni sumar hits/misses, es lo mismo que mirar la cola de cocina
    const cocina = (
      await Promise.all(cocinaIds.map(getCocinaOrderForDisplay))
    ).filter(Boolean);

    // queue:pendientes:{userId} -> una entrada por usuario con sus orderIds
    const pendientes = await Promise.all(
      pendientesKeys.map(async (key) => ({
        userId: Number(key.split(":")[2]),
        orderIds: await redisClient.lRange(key, 0, -1),
      })),
    );

    // Listado de todas las keys que hay ahora mismo en Redis, con su tipo
    // (HASH, LIST, SET, STRING), para poder mostrarlas en la pestaña de debug
    const keys = await Promise.all(
      allKeys
        .sort()
        .map(async (key) => ({ key, type: await redisClient.type(key) })),
    );

    response.json({
      cache: {
        hits: Number(hits) || 0,
        misses: Number(misses) || 0,
        lastMiss: lastMissRaw ? JSON.parse(lastMissRaw) : null,
      },
      queueCocina: cocina,
      queuePendientes: pendientes,
      keys,
      activePromotion,
      topProducts,
    });
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// devuelve solo la promocion que esta activa en redis, cuando expira, devuelve null
// la reactivacion debe hacerse explicitamente mediante el boton
async function getActivePromotion() {
  const promotion = await redisClient.hGetAll(PROMOTION_KEY);
  // si no esta activa la promo no devuelve nada
  if (Object.keys(promotion).length === 0) return null;

  return {
    productId: Number(promotion.productId),
    productName: promotion.productName,
    discountPercent: Number(promotion.discountPercent),
    ttl: await redisClient.ttl(PROMOTION_KEY),
  };
}

// reactiva manualmente la ultima promocion guardada en el miss
async function reactivateStoredPromotion() {
  //consulta al miss
  const { rows } = await pool.query(`
    SELECT p.id AS product_id, p.name AS product_name,
           pr.discount_percent, pr.duration_seconds
    FROM promotions pr
    JOIN products p ON p.id = pr.product_id
    WHERE pr.enabled = true
    ORDER BY pr.id DESC
    LIMIT 1
  `);
  if (rows.length === 0) return null;

  //almancena en el miss la promocion restaurada
  const storedPromotion = rows[0];
  await redisClient.hSet(PROMOTION_KEY, {
    productId: String(storedPromotion.product_id),
    productName: storedPromotion.product_name,
    discountPercent: String(storedPromotion.discount_percent),
  });
  await redisClient.expire(PROMOTION_KEY, storedPromotion.duration_seconds);

  return getActivePromotion();
}

// tier visible para el ranking: el mas vendido queda en S, luego A, B y C.
function tierForRank(rank) {
  if (rank === 0) return "S";
  if (rank < 3) return "A";
  if (rank < 6) return "B";
  return "C";
}

// se mantiene el ranking en un SORTED SET, postgres informa las cantidades
// acumuladas para que el ranking tambien incluya pedidos creados antes del
// reinicio del backend.
async function getTopProducts() {
  // cache miss
  const { rows } = await pool.query(`
    SELECT p.id, p.name, p.price,
           COALESCE(SUM(CASE WHEN o.status <> 'expired' THEN oi.quantity ELSE 0 END), 0)::int AS total_sold
    FROM products p
    LEFT JOIN order_items oi ON oi.product_id = p.id
    LEFT JOIN orders o ON o.id = oi.order_id
    GROUP BY p.id, p.name, p.price
    ORDER BY total_sold DESC, p.id
  `);

  // almacena en una sorted set (TOP_PRODUCTS_KEY) con la cantidad y el producto
  if (rows.length > 0) {
    await redisClient.zAdd(
      TOP_PRODUCTS_KEY,
      rows.map((product) => ({
        score: Number(product.total_sold),
        value: String(product.id),
      })),
    );
  }

  //obtiene los ids de los productos ordenados por ventas y construye
  // la respuesta que recibe el frontend
  // 0: empieza desde el primer elemento
  // -1: obtiene todos los elementos
  // REV: true: devuelve los elementos de mayor a menor puntuación
  const rankedIds = await redisClient.zRange(TOP_PRODUCTS_KEY, 0, -1, {
    REV: true,
  });

  // obtiene mas info y almacena en un map para rankear
  const productsById = new Map(
    rows.map((product) => [String(product.id), product]),
  );

  return (
    rankedIds
      // busca los datos completos de cada ID manteniendo el orden del ranking
      .map((id) => productsById.get(id))
      // elimina los elementos que no se encontraron en rows evita devolver
      // undefined si redis tiene un ID antiguo que ya no existe en bd
      .filter(Boolean)
      .map((product, rank) => ({
        id: product.id,
        name: product.name,
        price: Number(product.price),
        totalSold: Number(product.total_sold),
        tier: tierForRank(rank),
      }))
  );
}

// crea o reemplaza la promocion activa, la clave desaparece sola en 120s.
app.post("/promotions", async (request, response) => {
  //obtiene y convierte los datos
  const { productId, discountPercent = 20 } = request.body;
  const numericProductId = Number(productId);
  const numericDiscount = Number(discountPercent);

  //validaciones de los datos
  if (
    !Number.isInteger(numericProductId) ||
    numericDiscount <= 0 ||
    numericDiscount >= 100
  ) {
    return response.status(400).json({
      message: "productId y un descuento entre 1 y 99 son requeridos",
    });
  }

  try {
    //verifica que exista el producto
    const { rows } = await pool.query(
      "SELECT id, name FROM products WHERE id = $1",
      [numericProductId],
    );
    if (rows.length === 0)
      return response.status(404).json({ message: "Producto no encontrado" });

    //desactiva promociones anteriores, busca todas las activas y las desactiva
    //porque el objetivo en esta situacion es controlar que haya una sola
    //en caso de que deseemos tener mas de una promoción eesto debemos modificarlo
    await pool.query(
      "UPDATE promotions SET enabled = false WHERE enabled = true",
    );

    //! esto podría mejorarse creando una funcion de cachePromotion donde
    //! se genere las promotions
    //guarda la nueva promoción en bd
    await pool.query(
      `INSERT INTO promotions (product_id, discount_percent, duration_seconds, enabled)
       VALUES ($1, $2, $3, true)`,
      [numericProductId, numericDiscount, PROMOTION_TTL_SECONDS],
    );

    //guarda la promoción en redis
    await redisClient.hSet(PROMOTION_KEY, {
      productId: String(rows[0].id),
      productName: rows[0].name,
      discountPercent: String(numericDiscount),
    });
    await redisClient.expire(PROMOTION_KEY, PROMOTION_TTL_SECONDS);

    //establece el ttl en la promocion
    response.status(201).json(await getActivePromotion());
  } catch (error) {
    //devuelve la promoción activa
    response.status(500).json({ message: error.message });
  }
});

//errores inesperados
app.get("/promotions/active", async (_request, response) => {
  try {
    response.json({ promotion: await getActivePromotion() });
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

//post para reactivar la promocion
app.post("/promotions/reactivate", async (_request, response) => {
  try {
    const promotion = await reactivateStoredPromotion();
    if (!promotion) {
      return response
        .status(404)
        .json({ message: "No hay una promocion guardada para reactivar" });
    }

    response.status(201).json(promotion);
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

//post para obtener el top
app.get("/products/top", async (_request, response) => {
  try {
    response.json({ products: await getTopProducts() });
  } catch (error) {
    response.status(500).json({ message: error.message });
  }
});

// publica la promocion inicial guardada en Postgres al arrancar la aplicacion.
// despues de que expire, solo vuelve a Redis mediante el boton de reactivacion
await reactivateStoredPromotion();

// Arranca el servidor HTTP recien despues de que Redis ya esta conectado
app.listen(port, () => {
  console.log(`Backend listening on port ${port}`);
});
