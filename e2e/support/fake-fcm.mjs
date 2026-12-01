/*
 * A fake Firebase Cloud Messaging for the E2E tests (Day 36). Plain Node, no
 * dependencies. Both of Google's endpoints the app calls:
 *
 *   POST /token                                   the service-account token swap: always grants
 *   POST /v1/projects/<project>/messages:send     records the message under its FID;
 *                                                 404 UNREGISTERED for a FID marked gone
 *
 * and the controls a test uses (each test registers its own random FID, so
 * tests running in parallel never see each other's messages):
 *
 *   GET  /__fake/messages/<fid>       everything sent to that FID
 *   POST /__fake/unregister/<fid>     from now on, that FID is an uninstalled app
 *   GET  /__fake/health
 *
 * It doesn't verify the JWT: fcm.test.ts checks the signature with the public key.
 */
import http from "node:http";

const port = Number(process.env.FAKE_FCM_PORT ?? 3105);
const messages = new Map(); // FID -> [message]
const gone = new Set();

const read = (req) =>
  new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(body));
  });

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    const parts = url.pathname.split("/");
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/__fake/health") return json(200, { ok: true });
    if (req.method === "POST" && url.pathname === "/token") {
      const form = new URLSearchParams(await read(req));
      if (!form.get("assertion")) return json(400, { error: "invalid_grant" });
      return json(200, { access_token: "fake-fcm-access", expires_in: 3600, token_type: "Bearer" });
    }
    if (req.method === "POST" && url.pathname.endsWith("/messages:send")) {
      if (req.headers.authorization !== "Bearer fake-fcm-access") return json(401, { error: { code: 401 } });
      const { message } = JSON.parse(await read(req));
      // Only `fid`: the deprecated `token` target would be a regression (Day 36 story 7).
      if (!message.fid) return json(400, { error: { code: 400, status: "INVALID_ARGUMENT" } });
      if (gone.has(message.fid)) {
        return json(404, {
          error: {
            code: 404,
            status: "NOT_FOUND",
            message: "Requested entity was not found.",
            details: [
              { "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" },
            ],
          },
        });
      }
      messages.set(message.fid, [...(messages.get(message.fid) ?? []), message]);
      return json(200, { name: `projects/${parts[3]}/messages/${Date.now()}` });
    }
    if (parts[1] === "__fake" && parts[2] === "messages" && parts[3]) {
      return json(200, messages.get(decodeURIComponent(parts[3])) ?? []);
    }
    if (req.method === "POST" && parts[1] === "__fake" && parts[2] === "unregister" && parts[3]) {
      gone.add(decodeURIComponent(parts[3]));
      return json(200, { ok: true });
    }
    json(404, { error: "not found" });
  })
  .listen(port);
