import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProvidersManageScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { assert, it } from "@effect/vitest";
import { SecretResolver } from "@t3tools/secret-provider-core/server/SecretResolver";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as Settings from "../serverSettings.ts";
import * as Bws from "./BwsBlindProxy.ts";
import * as BwsHttp from "./bwsHttp.ts";

const token = "fixture/test+% key~";
const formEncoded = new URLSearchParams({ v: token }).toString().slice(2);
const basic = "fixture-user:fixture-password";
const encoded = encodeURIComponent(token);
const base64 = Buffer.from(token).toString("base64");
const basic64 = Buffer.from(basic).toString("base64");
const allowed = "https://api.example.com";
const projectId = "00000000-0000-4000-8000-000000000001";
const created = {
  id: "00000000-0000-4000-8000-000000000002",
  projectId,
  key: "NEW_KEY",
  note: "New entry",
  value: token,
};

function testLayer(
  options: {
    readonly send?: typeof fetch;
    readonly resolved?: (keys: ReadonlyArray<string>) => void;
    readonly fixtures?: ReadonlyMap<string, string>;
    readonly createExitCode?: number;
  } = {},
) {
  const fixtures =
    options.fixtures ??
    new Map([
      ["bws://API_KEY", token],
      ["bws://BASIC", basic],
    ]);
  const entries: Array<{ id: string; key: string; note: string; value: string }> = [
    { id: "fake-id", key: "API_KEY", note: "Billing key", value: token },
  ];
  return Bws.layer.pipe(
    Layer.provide(Settings.layerTest()),
    Layer.provide(FeatureFlags.layerTest()),
    Layer.provide(
      Layer.succeed(HostProcess.Environment, {
        PIPELINE_BWS_ALLOWED_ORIGINS: `${allowed},https://httpbin.org`,
      }),
    ),
    Layer.provide(
      Layer.succeed(
        Bws.Fetch,
        options.send ?? (() => Promise.reject(new Error("unexpected request"))),
      ),
    ),
    Layer.provide(
      Layer.succeed(SecretResolver, {
        read: (references) =>
          Effect.sync(() => {
            options.resolved?.(references.map(({ reference }) => reference));
            return references.map(({ reference }) => fixtures.get(reference));
          }),
        invalidate: () => Effect.void,
        label: (id) => Effect.succeed(id),
      }),
    ),
    Layer.provide(
      Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          assert.isTrue(ChildProcess.isStandardCommand(command));
          if (!ChildProcess.isStandardCommand(command))
            return Effect.die("expected a direct invocation");
          const op = command.args[0];
          const code = ChildProcessSpawner.ExitCode(
            op === "pipeline-create" ? (options.createExitCode ?? 0) : 0,
          );
          if (op === "pipeline-create") {
            assert.deepStrictEqual(command.args, ["pipeline-create"]);
            assert.isTrue(Stream.isStream(command.options.stdin));
            if (code === 0) entries.push(created);
          }
          const output =
            op === "pipeline-projects"
              ? [{ id: projectId, name: "Staging" }]
              : op === "pipeline-create"
                ? created
                : entries;
          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.succeed(code),
              exitStatus: Effect.succeed({ _tag: "Exited", code }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.make(new TextEncoder().encode(JSON.stringify(output))),
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            }),
          );
        }),
      ),
    ),
  );
}

it.effect("injects only at the request boundary and masks reflected echoes in the result", () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const resolved: ReadonlyArray<string>[] = [];
  const provide = testLayer({
    resolved: (keys) => resolved.push(keys),
    send: (url, init) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(
        new Response(
          `${token} | ${encoded} | ${formEncoded} | ${base64} | ${basic64} | fixture-password`,
          {
            status: 200,
            statusText: base64,
            headers: { "x-reflection": encoded },
          },
        ),
      );
    },
  });
  return Effect.gen(function* () {
    const proxy = yield* Bws.BwsBlindProxy;
    const result = yield* proxy.request({
      url: `${allowed}/test?key={{SECRET:API_KEY}}`,
      method: "POST",
      headers: { "x-api-key": "{{SECRET:API_KEY}}" },
      body: "key={{SECRET:API_KEY}}",
      basicAuthKey: "BASIC",
    });
    assert.deepStrictEqual(resolved, [["bws://API_KEY", "bws://BASIC"]]);
    assert.equal(calls[0]?.url, `${allowed}/test?key=${encoded}`);
    assert.equal(new Headers(calls[0]?.init?.headers).get("x-api-key"), token);
    assert.equal(new Headers(calls[0]?.init?.headers).get("authorization"), `Basic ${basic64}`);
    assert.equal(calls[0]?.init?.body, `key=${token}`);
    assert.equal(calls[0]?.init?.redirect, "manual");
    assert.deepStrictEqual(result, {
      status: 200,
      statusText: "[REDACTED:API_KEY]",
      headers: { "content-type": "text/plain;charset=UTF-8", "x-reflection": "[REDACTED:API_KEY]" },
      body: "[REDACTED:API_KEY] | [REDACTED:API_KEY] | [REDACTED:API_KEY] | [REDACTED:API_KEY] | [REDACTED:BASIC] | [REDACTED:BASIC]",
    });
  }).pipe(Effect.provide(provide));
});

it.effect("redacts a response when all 16 keys are at the supported size limit", () => {
  const keys = Array.from({ length: 16 }, (_, index) => `KEY_${index}`);
  const values = keys.map((_, index) => String.fromCodePoint(0x1f600 + index).repeat(16_384));
  const provide = testLayer({
    fixtures: new Map(keys.map((key, index) => [`bws://${key}`, values[index]!])),
    send: () => Promise.resolve(new Response(`echo ${values[0]} end`)),
  });
  return Effect.gen(function* () {
    const proxy = yield* Bws.BwsBlindProxy;
    const result = yield* proxy.request({
      url: allowed,
      method: "POST",
      body: keys.map((key) => `{{SECRET:${key}}}`).join(" "),
    });
    assert.equal(result.body, "echo [REDACTED:KEY_0] end");
  }).pipe(Effect.provide(provide));
});

it.effect(
  "refuses echo hosts, unapproved destinations and unsafe URL components before reading",
  () =>
    Effect.gen(function* () {
      const proxy = yield* Bws.BwsBlindProxy;
      const rejected = [
        "https://httpbin.org/anything",
        "https://requestbin.io/anything",
        "https://other.example.com/test",
        "http://api.example.com/test",
        "https://{{SECRET:API_KEY}}.example.com",
        "https://127.0.0.1/test",
        "file:///tmp/example",
        "data:text/plain,example",
      ];
      for (const url of rejected) {
        const error = yield* Effect.flip(
          proxy.request({
            url,
            method: "GET",
            headers: { authorization: "Bearer {{SECRET:API_KEY}}" },
          }),
        );
        assert.equal(error._tag, "BwsProxyError");
      }
    }).pipe(
      Effect.provide(
        testLayer({
          resolved: () => assert.fail("a rejected destination must never resolve a secret"),
          send: () => assert.fail("a rejected destination must never make a request"),
        }),
      ),
    ),
);

it.effect("redacts transport errors and reports the exact missing key without a restart", () =>
  Effect.gen(function* () {
    const proxy = yield* Bws.BwsBlindProxy;
    const error = yield* Effect.flip(
      proxy.request({
        url: allowed,
        method: "GET",
        headers: { authorization: "{{SECRET:API_KEY}}" },
      }),
    );
    assert.include(error.message, "[REDACTED:API_KEY]");
    for (const form of [token, encoded, base64]) assert.notInclude(JSON.stringify(error), form);
    assert.deepStrictEqual(yield* proxy.list({ q: "billing" }), {
      configured: true,
      keys: [{ key: "API_KEY", note: "Billing key", reference: "bws://API_KEY" }],
    });
    const missing = yield* proxy.verify({ key: "MISSING_KEY" });
    assert.equal(missing.exists, false);
    assert.equal(missing.reference, "bws://MISSING_KEY");
    assert.include(missing.guidance, "MISSING_KEY");
  }).pipe(
    Effect.provide(
      testLayer({
        send: () => Promise.reject(new Error(`${token} ${encoded} ${base64}`)),
      }),
    ),
  ),
);

class BwsTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.bws) {}

it.effect("distinguishes a denied Bitwarden write from an uncertain outcome", () =>
  Effect.gen(function* () {
    for (const [createExitCode, expected] of [
      [77, "write_denied"],
      [1, "unconfirmed"],
    ] as const) {
      const outcome = yield* Effect.gen(function* () {
        const proxy = yield* Bws.BwsBlindProxy;
        return yield* proxy.create({
          provider: SecretProviderId.make("bws"),
          projectId,
          key: created.key,
          note: "",
          value: Redacted.make(token),
        });
      }).pipe(Effect.provide(testLayer({ createExitCode })));
      assert.deepStrictEqual(outcome, { status: expected });
    }
  }),
);

it.effect("serves metadata through scoped HTTP routes with cache disabled", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const scopes = new Set<AuthEnvironmentScope>();
      const routes = HttpApiBuilder.layer(BwsTestApi).pipe(
        Layer.provide(BwsHttp.layer),
        Layer.provide(testLayer()),
        Layer.provide(
          Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
            Effect.provideService(effect, EnvironmentAuthenticatedPrincipal, {
              sessionId: AuthSessionId.make("bws-test"),
              subject: "bws-test",
              method: "bearer-access-token",
              scopes,
            }),
          ),
        ),
        Layer.provide(HttpPlatform.layer),
        Layer.provide(Etag.layerWeak),
        Layer.provide(NodeServices.layer),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const list = () => handler(new Request("http://localhost/api/pipeline/bws/keys?q=billing"));
      const verify = () =>
        handler(
          new Request("http://localhost/api/pipeline/bws/verify", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ key: "API_KEY" }),
          }),
        );
      const projects = () =>
        handler(new Request("http://localhost/api/pipeline/bws/projects?provider=bws"));
      const create = (id = projectId) =>
        handler(
          new Request("http://localhost/api/pipeline/bws/create", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              provider: "bws",
              projectId: id,
              key: "NEW_KEY",
              note: "New entry",
              value: token,
            }),
          }),
        );
      assert.equal((yield* Effect.promise(projects)).status, 403);
      assert.equal((yield* Effect.promise(() => create())).status, 403);
      assert.equal((yield* Effect.promise(list)).status, 403);
      assert.equal((yield* Effect.promise(verify)).status, 403);
      scopes.add(AuthProvidersManageScope);
      const allowed = yield* Effect.promise(list);
      assert.equal(allowed.status, 200);
      assert.equal(allowed.headers.get("cache-control"), "no-store");
      assert.deepStrictEqual(yield* Effect.promise(() => allowed.json()), {
        configured: true,
        keys: [{ key: "API_KEY", note: "Billing key", reference: "bws://API_KEY" }],
      });
      const verified = yield* Effect.promise(verify);
      assert.equal(verified.status, 200);
      assert.deepStrictEqual(yield* Effect.promise(() => verified.json()), {
        exists: true,
        key: "API_KEY",
        note: "Billing key",
        reference: "bws://API_KEY",
      });
      const available = yield* Effect.promise(projects);
      assert.equal(available.headers.get("cache-control"), "no-store");
      assert.deepStrictEqual(yield* Effect.promise(() => available.json()), {
        available: true,
        projects: [{ id: projectId, name: "Staging" }],
      });
      const wrong = yield* Effect.promise(() => create("00000000-0000-4000-8000-000000000003"));
      assert.deepStrictEqual(yield* Effect.promise(() => wrong.json()), { status: "unavailable" });
      const saved = yield* Effect.promise(() => create());
      assert.equal(saved.headers.get("cache-control"), "no-store");
      assert.deepStrictEqual(yield* Effect.promise(() => saved.json()), {
        status: "created",
        key: "NEW_KEY",
        reference: "bws://NEW_KEY",
      });
      const repeated = yield* Effect.promise(() => create());
      assert.deepStrictEqual(yield* Effect.promise(() => repeated.json()), { status: "exists" });
    }),
  ),
);
