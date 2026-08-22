
//Conexion a la bd de persistencia

import pg from "pg"; // driver oficial de Postgres para Node

const { Pool } = pg;

// Pool de conexiones: en vez de abrir una conexion nueva por cada query,
// mantiene varias abiertas y las reutiliza. DATABASE_URL viene de docker-compose.yml
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});
