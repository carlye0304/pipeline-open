import * as Schema from "effect/Schema";

import { SecretProviderId } from "./secretReference.ts";

export const BwsKeyName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/),
);

export const BWS_KEYS_LIMIT = 100;
export const BwsKeysQuery = Schema.Struct({
  q: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  provider: Schema.optionalKey(SecretProviderId),
});

export const BwsVerifyInput = Schema.Struct({
  key: BwsKeyName,
  provider: Schema.optionalKey(SecretProviderId),
});

export const BwsProjectsQuery = Schema.Struct({ provider: SecretProviderId });
export const BwsProject = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  name: Schema.String,
});
export const BwsProjectsResult = Schema.Struct({
  available: Schema.Boolean,
  projects: Schema.Array(BwsProject),
});
export const BwsCreateInput = Schema.Struct({
  provider: SecretProviderId,
  projectId: BwsProject.fields.id,
  key: BwsKeyName,
  value: Schema.RedactedFromValue(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  ),
  note: Schema.String.check(Schema.isMaxLength(500)),
});
export const BwsCreateResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("created"), key: BwsKeyName, reference: Schema.String }),
  Schema.Struct({
    status: Schema.Literals(["exists", "unavailable", "write_denied", "unconfirmed"]),
  }),
]);

export const BwsKeysResult = Schema.Struct({
  configured: Schema.Boolean,
  keys: Schema.Array(
    Schema.Struct({
      key: BwsKeyName,
      note: Schema.String,
      reference: Schema.String,
      projectId: Schema.optionalKey(Schema.String),
    }),
  ),
  error: Schema.optionalKey(Schema.String),
});

export const BwsVerifyResult = Schema.Struct({
  exists: Schema.Boolean,
  key: BwsKeyName,
  reference: Schema.String,
  note: Schema.optionalKey(Schema.String),
  guidance: Schema.optionalKey(Schema.String),
});
