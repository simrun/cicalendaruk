import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { postToAdmin } from "../scripts/post-to-admin.ts";

test("maintainers' scripts cope with a token that's still spreading", async (t) => {
  process.env.ADMIN_TOKEN = "test-token";
  let replies: number[] = [];
  const received: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    received.push(`${request.url} ${request.headers.authorization} ${body}`);
    response.writeHead(replies.shift()!).end('{"added":1}');
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const send = (...statuses: number[]) => {
    replies = statuses;
    received.length = 0;
    return postToAdmin(
      `http://127.0.0.1:${port}`,
      "/admin/import",
      [1],
      [1, 1],
    );
  };

  assert.deepEqual(await send(404, 404, 200), { added: 1 });
  const request = "/admin/import Bearer test-token [1]";
  assert.deepEqual(received, [request, request, request]);

  await assert.rejects(send(404, 404, 404, 200), /doesn't accept ADMIN_TOKEN/);
  // Anything else might have done something, so don't repeat it.
  await assert.rejects(send(500, 200), /status 500/);
  assert.equal(received.length, 1);
});
