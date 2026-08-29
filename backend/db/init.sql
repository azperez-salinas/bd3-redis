--BASE DE DATOS DE PERSISTENCIA PARA CACHE MISS

-- Clientes de la pancheria
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL
);

-- Catalogo de productos. Fuente de verdad detras del cache de Redis (product:{id})
CREATE TABLE products (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  price NUMERIC NOT NULL,
  stock INT NOT NULL DEFAULT 0
);

-- Ordenes de los clientes.
-- status: pending (en queue:pendientes) | processing (en queue:cocina) | done | expired
-- ttl_seconds: mismo valor que se usa para el EXPIRE de order:{id} en Redis
CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  ttl_seconds INT NOT NULL
);

-- Detalle de productos y cantidades de cada orden (relacion N a N entre orders y products)
CREATE TABLE order_items (
  order_id INT REFERENCES orders(id),
  product_id INT REFERENCES products(id),
  quantity INT NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

-- Datos de prueba
INSERT INTO users (name, email) VALUES
  ('Lihue', 'lihue@example.com'),
  ('Ariana', 'ariana@example.com'),
  ('Lautaro', 'lautaro@example.com'),
  ('Diego', 'diego@example.com');

-- Carga el catalogo de productos desde products.csv (montado junto a este script)
COPY products(name, price, stock)
FROM '/docker-entrypoint-initdb.d/products.csv'
WITH (FORMAT csv, HEADER true);

-- Configuracion persistente de la promocion que se publica temporalmente en Redis.
CREATE TABLE promotions (
  id SERIAL PRIMARY KEY,
  product_id INT NOT NULL REFERENCES products(id),
  discount_percent NUMERIC NOT NULL CHECK (discount_percent > 0 AND discount_percent < 100),
  duration_seconds INT NOT NULL DEFAULT 30 CHECK (duration_seconds > 0),
  enabled BOOLEAN NOT NULL DEFAULT true
);

-- La promocion se activa en Redis mediante POST /promotions y vive alli durante
-- duration_seconds. El registro en Postgres conserva la configuracion.
COPY promotions(product_id, discount_percent, duration_seconds, enabled)
FROM '/docker-entrypoint-initdb.d/promotions.csv'
WITH (FORMAT csv, HEADER true);