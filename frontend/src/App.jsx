import { useEffect, useState } from "react";
import { api } from "./api";
import ClienteView from "./components/ClienteView";
import CocinaView from "./components/CocinaView";
import RedisView from "./components/RedisView";

export default function App() {
  const [users, setUsers] = useState([]);
  const [userId, setUserId] = useState(null); // usuario "logueado" actual (simulado)
  const [tab, setTab] = useState("cliente"); // pestaña activa: cliente | cocina | redis
  const [products, setProducts] = useState([]); // catalogo, se pide una sola vez (ver mas abajo)

  // No hay login: se simula "quien soy" con este selector y ese id
  // es el que viaja en cada request al backend.
  useEffect(() => {
    api.getUsers().then((data) => {
      setUsers(data.users);
      if (data.users.length > 0) setUserId(data.users[0].id);
    });
  }, []);

  // El menu se pide una sola vez al cargar la app, no cada vez que se entra
  // a la pestaña Cliente. Ver Redis (product:{id}, hits/misses) se llena
  // recien al confirmar un pedido, no al listar el catalogo.
  useEffect(() => {
    api.getProducts().then((data) => setProducts(data.products));
  }, []);

  return (
    <main className="page">
      <h1>Pancheria</h1>

      {/* Barra de pestañas: cambia el estado "tab", no navega de pagina */}
      <nav className="tabs">
        <button className={tab === "cliente" ? "active" : ""} onClick={() => setTab("cliente")}>
          Cliente
        </button>
        <button className={tab === "cocina" ? "active" : ""} onClick={() => setTab("cocina")}>
          Pedidos
        </button>
        <button className={tab === "redis" ? "active" : ""} onClick={() => setTab("redis")}>
          Visualizar Redis
        </button>

        {/* Selector de usuario: solo tiene sentido en la pestaña Cliente */}
        {tab === "cliente" && (
          <select value={userId ?? ""} onChange={(event) => setUserId(Number(event.target.value))}>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </select>
        )}
      </nav>

      {/* Solo se monta el componente de la pestaña activa */}
      {tab === "cliente" && userId && <ClienteView userId={userId} products={products} />}
      {tab === "cocina" && <CocinaView />}
      {tab === "redis" && <RedisView />}
    </main>
  );
}
