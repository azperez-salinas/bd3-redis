# Prompts usados durante el desarrollo

Va el registro de los prompts que fui usando para armar el proyecto (pancheria con redis + postgres + react). Los dejo mas o menos en el orden que los fui tirando, a medida que avanzaba.

---

Tengo una base ya hecha por el profesor de redis, necesito que haya una base sql de respaldo, postgres por ejemplo, sumalo al yml



armame un archivo init.sql con las tablas users, products, orders, order_items. que products se cargue de un csv que inventes vos con productos de pancheria (yo descargo el csv y lo pongo en el proyecto)

como hago para que postgres cargue el csv solo la primera vez que se crea el contenedor

necesito datos de prueba, ponele 4 usuarios lihue ariana lautaro diego

ahora en el backend quiero un pool de conexiones a postgres, separado en un archivo aparte (db.js) para no mezclar todo en server.js

hazme el endpoint GET /products que traiga el catalogo directo de postgres

y GET /users tambien, para que el frontend pueda elegir que usuario soy ya que no hay login

ahora quiero usar redis como cache de productos. explicame bien el patron a seguir antes de escribir codigo

por cada producto necesitamos fijarnos si esta en redis o no, si no hay q buscarlo en postgres , es individual por producto, no toda la lista

quiero que el cache de producto tenga un TTL de 20 segundos, para que en la demo se vean misses seguido y no tenga que esperar

tengo que contar cuantos hits y misses hubo en total, en algun lado de redis, para despues mostrarlo en el frontend

guardame tambien cual fue el ultimo miss (que producto fue y cuando) para mostrarlo en pantalla

ahora quiero el post /orders que cree el pedido. tiene que guardarse en postgresy ademas replicarse en redis

la orden en redis quiero que sea un hash, y que tenga un TTL de "reserva", tipo 30 segundos, si en ese tiempo el cliente no la pasa a cocina se pierde

necesito una cola por usuario de pedidos pendientes, en redis. crea una fifousa una lista 

entonces armame GET /orders/pending/:userId que lea esa lista y me devuelva las ordenes con su ttl restante

ahora necesito el endpoint para procesar un pedido, que lo saque de la cola de pendientes del usuario y lo mande a una cola general de cocina 

la cola de cocina tambien va a tener su propio ttl distinto al de pendientes? quiero que sea otro concepto ttl de cache, no de reserva. si vence no se pierde el pedido, solo se va de memoria y hay que reponerlo desde postgres

armame esa funcion de reponer la orden de cocina desde postgres si ya no esta en redis 

quiero diferenciar: mirar la cola de cocina (solo lectura, no debe sumar hit miss) de procesarla de verdad (ahi si cuenta) como lo separo en dos funciones???

y el endpoint /orders/kitchen/next que saque el primero de la cola , lo marque done en postgres y borre el hash de redis

me tira undefined la funcion en el next de cocina

quiero armar el frontend ahora. react y3 vistas la de cliente la de cocina y la de redis

en cliente quiero el selector de usuario, el listado de productos con boton de agregar cantidad, y el carrito para mandar el pedido

en cocina quiero ver la cola de pedidos y un boton tomar siguiente

la de redis es la que mas me importa para mostrarle al profe quiero que muestre en tiempo real hits, misses,  el ultimo miss, el contenido de la cola de cocina, las colas de pendientes por usuario, y todas las keys que hay en redis con su tipo

añadi polling cada 2 segundos para que se actualice solo


me tira cors error cuando el frontend llama al backend


