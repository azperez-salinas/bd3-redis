const BASE_URL = "/api";

// Wrapper chico para no repetir el manejo de errores en cada fetch.
// Vite reescribe /api/* hacia el backend (ver vite.config.js).
async function request(path, options) {
  const response = await fetch(`${BASE_URL}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });

  if (!response.ok) {
    // el backend manda { message: "..." } en los errores; si no se puede
    // leer el body igual se arma un error generico con el status code
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || `Error ${response.status}`);
  }

  return response.json();
}

// Un metodo por cada endpoint del backend, para no repetir fetch() por toda la UI
export const api = {
  getUsers: () => request("/users"),
  getProducts: () => request("/products"),
  createOrder: (order) =>
    request("/orders", { method: "POST", body: JSON.stringify(order) }),
  getPending: (userId) => request(`/orders/pending/${userId}`),
  procesarOrder: (orderId) =>
    request(`/orders/${orderId}/procesar`, { method: "POST" }),
  getKitchen: () => request("/orders/kitchen"),
  nextKitchen: () => request("/orders/kitchen/next", { method: "POST" }),
  getRedisDebug: () => request("/redis/debug"),

  getActivePromotion: () => request("/promotions/active"),
  createPromotion: (promotion) =>
    request("/promotions", { method: "POST", body: JSON.stringify(promotion) }),
  reactivatePromotion: () =>
    request("/promotions/reactivate", { method: "POST" }),
  getTopProducts: () => request("/products/top"),
};
