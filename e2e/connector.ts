// Connect to Lantern's MCP connector the way an AI client does (register, consent, token), then
// call its tools. Used to make AI drafts for the browser tests through the real connector.
import { createHash, randomBytes } from "node:crypto";
import { expect } from "@playwright/test";
import { API } from "./lantern";

const REDIRECT = "http://127.0.0.1:9/callback"; // never followed; the code is read from the redirect
const RESOURCE = `${API}/mcp`;

const b64url = (bytes: Buffer) => bytes.toString("base64url");

/** Sign in with edit access and return a function that calls a connector tool. */
export async function connectClient(): Promise<(tool: string, args: object) => Promise<unknown>> {
  const registered = await fetch(`${API}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Browser tests",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    }),
  });
  expect(registered.status).toBe(201);
  const { client_id } = await registered.json();

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "e2e",
    scope: "lantern:read lantern:write",
    resource: RESOURCE,
  });
  const consent = await fetch(`${API}/authorize?${query}`);
  expect(consent.status).toBe(200);
  const handle = (await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
  const approve = await fetch(`${API}/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: consent.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "),
    },
    body: new URLSearchParams({ handle, decision: "approve", access: "edit" }),
  });
  expect(approve.status).toBe(302);
  const code = new URL(approve.headers.get("location") ?? "").searchParams.get("code") ?? "";

  const token = await fetch(`${API}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  });
  expect(token.status).toBe(200);
  const { access_token } = await token.json();

  let id = 0;
  return async (tool, args) => {
    const res = await fetch(RESOURCE, {
      method: "POST",
      headers: {
        authorization: `Bearer ${access_token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    const reply = await res.json();
    expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
    return reply.result.structuredContent?.result ?? reply.result;
  };
}
