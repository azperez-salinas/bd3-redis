import { useEffect, useState } from "react";
import { api } from "../api";

const POLL_MS = 3000; // cada cuanto se refresca la cola de cocina en pantalla

export default function CocinaView() {
  const [orders, setOrders] = useState([]); // cola de cocina completa, en orden FIFO
  const [lastTaken, setLastTaken] = useState(null); // ultimo pedido que se tomo, para mostrar feedback

  const loadKitchen = () => api.getKitchen().then((data) => setOrders(data.orders));

  // Trae la cola al montar el componente y despues cada POLL_MS
  useEffect(() => {
    loadKitchen();
    const interval = setInterval(loadKitchen, POLL_MS);
    return () => clearInterval(interval);
  }, []);

  // Toma el primero de la cola (LPOP en el backend) y lo marca resuelto
  const tomarSiguiente = async () => {
    try {
      const order = await api.nextKitchen();
      setLastTaken(order);
      loadKitchen(); // refresca la lista al toque para que desaparezca el que se tomo
    } catch (error) {
      // por ejemplo, si la cola esta vacia (404 del backend)
      setLastTaken(null);
    }
  };

  return (
    <section>
      <h2>Cola de cocina (FIFO)</h2>
      {/* filter(Boolean) por si el backend llegara a mandar algun null */}
      <ul className="order-list">
        {orders.filter(Boolean).map((order, index) => (
          <li key={order.id}>
            <span>
              {index === 0 ? "Siguiente -> " : ""}Pedido #{order.id} — usuario {order.userId} —{" "}
              {order.items.length} productos —{" "}
              {order.ttl >= 0 ? `TTL: ${order.ttl}s` : "fuera de cache (se repone al procesarla)"}
            </span>
          </li>
        ))}
        {orders.length === 0 && <li>No hay pedidos en cocina</li>}
      </ul>

      <button onClick={tomarSiguiente}>Tomar siguiente pedido</button>

      {lastTaken && (
        <p>
          Preparando pedido #{lastTaken.id} (usuario {lastTaken.userId})
        </p>
      )}
    </section>
  );
}
