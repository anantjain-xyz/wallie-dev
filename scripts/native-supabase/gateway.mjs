import http from "node:http";
import net from "node:net";
const server = http.createServer((request, response) => {
  const route = request.url.match(/^\/(auth|rest|storage|realtime)\/v1(?=\/|$)/);
  if (!route) return response.writeHead(404).end();
  const name = route[1],
    isRealtime = name === "realtime",
    headers = { ...request.headers };
  if (isRealtime) headers.host = "realtime-dev.localhost";
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.origin)) {
    response.setHeader("access-control-allow-origin", request.headers.origin);
    response.setHeader(
      "access-control-allow-headers",
      request.headers["access-control-request-headers"] || "*",
    );
    response.setHeader("access-control-allow-methods", "GET,HEAD,POST,PATCH,PUT,DELETE,OPTIONS");
    if (request.method === "OPTIONS") return response.writeHead(204).end();
  }
  const upstream = http.request(
    {
      hostname: "127.0.0.1",
      port: { auth: 54525, rest: 54526, storage: 54528, realtime: 54527 }[name],
      method: request.method,
      headers,
      path: (isRealtime ? "/api" : "") + request.url.slice(route[0].length),
    },
    (result) => {
      response.writeHead(result.statusCode, result.headers);
      result.pipe(response);
    },
  );
  upstream.on("error", () => response.writeHead(502).end());
  request.pipe(upstream);
});
server.on("upgrade", (request, socket, head) => {
  if (!request.url.startsWith("/realtime/v1/websocket")) return socket.destroy();
  const upstream = net.connect(54527, "127.0.0.1", () => {
    const headers = { ...request.headers, host: "realtime-dev.localhost" };
    upstream.write(
      "GET " +
        request.url.replace("/realtime/v1", "/socket") +
        " HTTP/1.1\r\n" +
        Object.entries(headers)
          .map(([k, v]) => k + ": " + v)
          .join("\r\n") +
        "\r\n\r\n",
    );
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
server.listen(54521, "127.0.0.1");
