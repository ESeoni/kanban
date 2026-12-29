// Warm local-only development server.
//
// Serves public/ and runs the compiled api/ handlers in this one Node
// process, avoiding vercel dev's per-invocation local function process
// startup/teardown. Production deployment is unchanged: Vercel still
// builds and runs api/*.ts as functions.
//
// Run through the package script in the README so .env.local is loaded
// by dotenv-cli before this process starts.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const publicRoot = path.join(projectRoot, "public");
const compiledApiRoot = path.join(projectRoot, ".local-dev", "api");
const port = Number(process.env.PORT ?? 3001);
const host = "127.0.0.1";

const mimeTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

const moduleCache = new Map();

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function readRequestBody(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

async function handleApi(request, response, url) {
  const route = decodeURIComponent(url.pathname.slice("/api/".length));

  if (!route || route.includes("\\")) {
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "API route not found." }));
    return;
  }

  const modulePath = path.resolve(compiledApiRoot, `${route}.js`);

  if (!isInside(compiledApiRoot, modulePath)) {
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "API route not found." }));
    return;
  }

  let module = moduleCache.get(modulePath);

  if (!module) {
    try {
      module = await import(pathToFileURL(modulePath).href);
    } catch (error) {
      if (error?.code === "ERR_MODULE_NOT_FOUND") {
        response.writeHead(404, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "API route not found." }));
        return;
      }
      throw error;
    }

    moduleCache.set(modulePath, module);
  }

  const handler = module[request.method];

  if (typeof handler !== "function") {
    response.writeHead(405, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Method not allowed." }));
    return;
  }

  const headers = new Headers();

  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }

  const body =
    request.method === "GET" || request.method === "HEAD"
      ? undefined
      : await readRequestBody(request);

  const webRequest = new Request(url, {
    method: request.method,
    headers,
    body: body?.length ? body : undefined,
  });

  const webResponse = await handler(webRequest);
  const responseBody = Buffer.from(await webResponse.arrayBuffer());
  const responseHeaders = {};

  for (const [name, value] of webResponse.headers.entries()) {
    if (name.toLowerCase() !== "set-cookie") {
      responseHeaders[name] = value;
    }
  }

  const setCookies =
    typeof webResponse.headers.getSetCookie === "function"
      ? webResponse.headers.getSetCookie()
      : [];

  if (setCookies.length > 0) {
    responseHeaders["set-cookie"] = setCookies;
  }

  response.writeHead(webResponse.status, responseHeaders);
  response.end(request.method === "HEAD" ? undefined : responseBody);
}

async function handleStatic(request, response, url) {
  let pathname = decodeURIComponent(url.pathname);

  if (pathname === "/") pathname = "/index.html";

  const filePath = path.resolve(publicRoot, `.${pathname}`);

  if (!isInside(publicRoot, filePath)) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  let resolvedPath = filePath;

  try {
    const info = await stat(resolvedPath);

    if (info.isDirectory()) {
      resolvedPath = path.join(resolvedPath, "index.html");
    }

    const body = await readFile(resolvedPath);
    const contentType =
      mimeTypes.get(path.extname(resolvedPath).toLowerCase()) ??
      "application/octet-stream";

    response.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }

    throw error;
  }
}

const server = createServer(async (request, response) => {
  const startedAt = performance.now();

  // Preserve the browser's Host header in request.url. The API handlers
  // compare Origin against request.url for their same-origin check, so
  // hard-coding 127.0.0.1 here makes a page opened as localhost look
  // cross-origin and return 403.
  const requestHost = request.headers.host ?? `${host}:${port}`;
  const allowedHosts = new Set([
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
  ]);

  if (!allowedHosts.has(requestHost.toLowerCase())) {
    response.writeHead(403, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Local dev host rejected." }));
    console.log(`${request.method} ${request.url} 403 0.0ms`);
    return;
  }

  const url = new URL(request.url ?? "/", `http://${requestHost}`);

  try {
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
    } else {
      await handleStatic(request, response, url);
    }
  } catch (error) {
    console.error(`${request.method} ${url.pathname} failed.`, error);

    if (!response.headersSent) {
      response.writeHead(500, { "Content-Type": "application/json" });
    }

    response.end(JSON.stringify({ error: "Local dev server error." }));
  } finally {
    const duration = performance.now() - startedAt;
    console.log(
      `${request.method} ${url.pathname} ${response.statusCode} ${duration.toFixed(1)}ms`,
    );
  }
});

server.listen(port, host, () => {
  console.log(`Warm local dev server: http://localhost:${port}`);
  console.log(`Also reachable at http://${host}:${port}; stick to one host so cookies stay put.`);
  console.log("API handlers stay loaded in this process.");
  console.log("Restart after changing api/*.ts; public/ is read fresh.");
});
