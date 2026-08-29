import { useEffect, useState } from "react";
import { api } from "../api";

const TTL_SECONDS = 30; // debe coincidir con DEFAULT_ORDER_TTL_SECONDS del backend
const POLL_MS = 3000; // cada cuanto se refresca la cola de pendientes en pantalla

export default function ClienteView({ userId, products }) {
  const [cart, setCart] = useState({}); // { productId: cantidad } de lo que se esta armando, sin confirmar
  const [pending, setPending] = useState([]); // pedidos ya confirmados que siguen pendientes
  const [message, setMessage] = useState(""); // feedback tras confirmar un pedido
  const [promotion, setPromotion] = useState(null);
  const [topProducts, setTopProducts] = useState([]);

  useEffect(() => {
    const loadPromotion = () =>
      api.getActivePromotion().then((data) => setPromotion(data.promotion));
    loadPromotion();
    const interval = setInterval(loadPromotion, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const loadTopProducts = () =>
      api.getTopProducts().then((data) => setTopProducts(data.products));
    loadTopProducts();
    const interval = setInterval(loadTopProducts, 5000);
    return () => clearInterval(interval);
  }, []);

  // Se re-consulta sola cada POLL_MS para que el TTL en pantalla se acerque
  // al TTL real de Redis, sin tener que calcular un countdown en el cliente.
  useEffect(() => {
    const loadPending = () =>
      api.getPending(userId).then((data) => setPending(data.orders));
    loadPending();
    const interval = setInterval(loadPending, POLL_MS);
    return () => clearInterval(interval);
  }, [userId]);

  // Actualiza la cantidad elegida para un producto en el carrito local (no confirmado aun)
  const setQuantity = (productId, quantity) => {
    setCart((prev) => ({ ...prev, [productId]: Math.max(0, quantity) }));
  };

  const activarPromocion = async (productId) => {
    try {
      const data = await api.createPromotion({
        productId,
        discountPercent: 20,
      });
      setPromotion(data);
      setMessage("Promocion activada por 30 segundos");
    } catch (error) {
      setMessage(error.message);
    }
  };

  const reactivarPromocion = async () => {
    try {
      const data = await api.reactivatePromotion();
      setPromotion(data);
      setMessage("Promocion reactivada por 30 segundos");
    } catch (error) {
      setMessage(error.message);
    }
  };

  // Arma el pedido a partir del carrito y lo manda a crear al backend
  const confirmarPedido = async () => {
    // solo mandamos los productos con cantidad > 0
    const items = Object.entries(cart)
      .filter(([, quantity]) => quantity > 0)
      .map(([productId, quantity]) => ({
        productId: Number(productId),
        quantity,
      }));

    if (items.length === 0) {
      setMessage("Agrega al menos un producto");
      return;
    }

    await api.createOrder({ userId, items, ttlSeconds: TTL_SECONDS });
    setCart({}); // vacia el carrito
    setMessage("Pedido creado");
    api.getPending(userId).then((data) => setPending(data.orders)); // refresca la lista al toque, sin esperar al proximo poll
  };

  // Mueve un pedido de "pendiente" a la cola de cocina
  const marcarAProcesar = async (orderId) => {
    await api.procesarOrder(orderId);
    api.getPending(userId).then((data) => setPending(data.orders));
  };

  return (
    <div className="columns">
      {/* Columna izquierda: catalogo con un input de cantidad por producto */}
      <section>
        <h2>Menu</h2>
        {promotion && (
          <div className="promotion-banner">
            <strong>
              {promotion.discountPercent}% de descuento en{" "}
              {promotion.productName}
            </strong>
            <span>Quedan {promotion.ttl}s</span>
          </div>
        )}
        {!promotion && (
          <button className="reactivate-button" onClick={reactivarPromocion}>
            Reactivar promocion
          </button>
        )}
        <ul className="product-list">
          {products.map((product) => {
            const isPromoted = promotion?.productId === product.id;
            const discountedPrice =
              product.price * (1 - (promotion?.discountPercent || 0) / 100);

            return (
              <li key={product.id}>
                <span>
                  {product.name} — $
                  {isPromoted ? discountedPrice.toFixed(2) : product.price}
                  {isPromoted && (
                    <small className="promo-price"> precio promo</small>
                  )}
                </span>
                <input
                  type="number"
                  min="0"
                  value={cart[product.id] || 0}
                  onChange={(event) =>
                    setQuantity(product.id, Number(event.target.value))
                  }
                />
                <button
                  className="small-button"
                  onClick={() => activarPromocion(product.id)}
                >
                  Promocionar
                </button>
              </li>
            );
          })}
        </ul>
        <button onClick={confirmarPedido}>Confirmar pedido</button>
        {message && <p>{message}</p>}
      </section>

      {/* Columna derecha: cola FIFO de pedidos del usuario, con su TTL restante */}
      <section>
        <h2>Mas comprados</h2>
        <ol className="top-products-list">
          {topProducts.map((product) => (
            <li key={product.id}>
              <span>
                {product.name} — {product.totalSold} vendidos
              </span>
              <strong className={`tier tier-${product.tier}`}>
                {product.tier}
              </strong>
            </li>
          ))}
          {topProducts.length === 0 && <li>Aun no hay ventas</li>}
        </ol>
        <p className="helper-text">S es el nivel mas alto, siguen A, B y C.</p>

        <h2>Mis pedidos pendientes</h2>
        <ul className="order-list">
          {pending.map((order) => (
            <li key={order.id}>
              <span>
                Pedido #{order.id} — {order.items.length} productos — TTL:{" "}
                {order.ttl}s
              </span>
              <button onClick={() => marcarAProcesar(order.id)}>
                Marcar a procesar
              </button>
            </li>
          ))}
          {pending.length === 0 && <li>No tenes pedidos pendientes</li>}
        </ul>
      </section>
    </div>
  );
}
