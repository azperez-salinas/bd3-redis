import { useEffect, useState } from "react";
import { api } from "../api";

const POLL_MS = 2000; // que tan seguido se refresca esta pantalla

export default function RedisView() {
  const [debugData, setDebugData] = useState(null); // todo el snapshot que devuelve /redis/debug

  // No hay push real desde Redis: se vuelve a pedir el estado cada POLL_MS,
  // asi en pantalla se ve actualizarse solo mientras se usa la app en otra pestaña
  useEffect(() => {
    const load = () => api.getRedisDebug().then(setDebugData);
    load();
    const interval = setInterval(load, POLL_MS);
    return () => clearInterval(interval);
  }, []);

  if (!debugData) return <section>Cargando estado de Redis...</section>;

  const { cache, queueCocina, queuePendientes, keys } = debugData;
  const total = cache.hits + cache.misses;
  const hitRate = total > 0 ? Math.round((cache.hits / total) * 100) : 0;

  return (
    <div className="redis-view">
      {/* Contadores globales de cache: suman tanto productos (al confirmar un
          pedido) como ordenes de cocina (al procesarlas) */}
      <section>
        <h2>Cache de productos (product:{"{id}"})</h2>
        <div className="stat-row">
          <div className="stat">
            <span className="stat-value">{cache.hits}</span>
            <span>hits</span>
          </div>
          <div className="stat">
            <span className="stat-value">{cache.misses}</span>
            <span>misses</span>
          </div>
          <div className="stat">
            <span className="stat-value">{hitRate}%</span>
            <span>hit rate</span>
          </div>
        </div>
        <p>
          Al confirmar un pedido se revisa cada producto: si su product:{"{id}"}
          ya esta en Redis es un hit; si expiro (TTL corto a proposito) y hay
          que reconstruirlo desde Postgres, es un miss. Lo mismo pasa con una
          orden al procesarla en cocina.
        </p>
        {cache.lastMiss && (
          <p>
            Ultimo miss ({new Date(cache.lastMiss.at).toLocaleTimeString()}):{" "}
            {cache.lastMiss.missingProducts.join(", ")}
          </p>
        )}
      </section>

      {/* Contenido real de la cola de cocina, leido en solo-lectura (no cuenta hit/miss) */}
      <section>
        <h2>queue:cocina (LIST, FIFO)</h2>
        <ul className="order-list">
          {queueCocina.filter(Boolean).map((order) => (
            <li key={order.id}>
              Pedido #{order.id} — usuario {order.userId} —{" "}
              {order.ttl >= 0 ? `TTL: ${order.ttl}s` : "fuera de cache"}
            </li>
          ))}
          {queueCocina.length === 0 && <li>vacia</li>}
        </ul>
      </section>

      {/* Una fila por cada usuario que tiene pedidos pendientes ahora mismo */}
      <section>
        <h2>queue:pendientes:{"{userId}"} (LIST, FIFO por usuario)</h2>
        <ul className="order-list">
          {queuePendientes.map((entry) => (
            <li key={entry.userId}>
              usuario {entry.userId}: [{entry.orderIds.join(", ") || "vacia"}]
            </li>
          ))}
          {queuePendientes.length === 0 && <li>no hay colas activas</li>}
        </ul>
      </section>

      {/* Todas las keys que existen en este momento en Redis, con su tipo */}
      <section>
        <h2>Keys en Redis ahora ({keys.length})</h2>
        <ul className="order-list">
          {keys.map(({ key, type }) => (
            <li key={key}>
              <span>{key}</span>
              <span>{type}</span>
            </li>
          ))}
          {keys.length === 0 && <li>no hay keys</li>}
        </ul>
      </section>
    </div>
  );
}
