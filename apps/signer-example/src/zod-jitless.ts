// Imported first: zod (used by the policy engine) otherwise probes `new Function('')` once to detect
// code generation. The signer's Content-Security-Policy blocks that probe, which zod tolerates but the
// browser reports as a policy violation. `jitless` skips the probe entirely.
;(globalThis as { __zod_globalConfig?: { jitless?: boolean } }).__zod_globalConfig = {
  ...(globalThis as { __zod_globalConfig?: object }).__zod_globalConfig,
  jitless: true,
}
export {}
