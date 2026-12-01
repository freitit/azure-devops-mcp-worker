/**
 * @description Type definition for the Node.js `node:module` `registerHooks` synchronous loader hook API.
 */
interface NodeModuleHooksRegistration {
  /**
   * @description Registers synchronous `resolve` and `load` hooks for Node ESM/CJS module loading.
   * @param hooks Hook callbacks intercepting module resolution and source loading.
   */
  registerHooks(hooks: {
    /**
     * @description Resolves a module specifier before Node loads it.
     * @param specifier Requested module specifier string.
     * @param context Resolution context containing parent URL and conditions.
     * @param nextResolve Next resolver in the Node module hook chain.
     * @returns Resolution result object with resolved URL and optional short-circuit flag.
     */
    resolve(
      specifier: string,
      context: { parentURL?: string; conditions: string[] },
      nextResolve: (specifier: string, context?: { parentURL?: string; conditions?: string[] }) => { url: string; shortCircuit?: boolean },
    ): { url: string; shortCircuit?: boolean };

    /**
     * @description Loads module source code for a resolved URL.
     * @param moduleUrl Resolved module URL string.
     * @param context Load context containing module format and import attributes.
     * @param nextLoad Next loader in the Node module hook chain.
     * @returns Loaded module format, source string, and optional short-circuit flag.
     */
    load(
      moduleUrl: string,
      context: { format?: string; importAttributes?: Record<string, string> },
      nextLoad: (moduleUrl: string, context?: { format?: string; importAttributes?: Record<string, string> }) => { format: string; source: string | ArrayBuffer; shortCircuit?: boolean },
    ): { format: string; source: string | ArrayBuffer; shortCircuit?: boolean };
  }): void;
}

/**
 * @description Minimal structural interface for accessing Node's built-in module loader without importing `node:module`
 * statically, keeping `tsc --noEmit` compatible with `tsconfig.json` `"types": ["@cloudflare/workers-types"]`.
 */
interface GlobalProcessWithBuiltinLoader {
  /**
   * @description Node.js `process` global exposing `getBuiltinModule`.
   */
  process?: {
    /**
     * @description Synchronously loads a Node built-in module by specifier.
     * @param moduleIdentifier Built-in module name such as `"node:module"`.
     * @returns Module exports object or `undefined` when unavailable.
     */
    getBuiltinModule?: (moduleIdentifier: string) => NodeModuleHooksRegistration | undefined;
  };
}

/**
 * @description Constructor signature matching Cloudflare Workers `WorkerEntrypoint`.
 */
export type WorkerEntrypointConstructor<EnvironmentType = unknown> = new (
  executionContext: ExecutionContext,
  environment: EnvironmentType,
) => {
  /**
   * @description Cloudflare Worker execution context bound to the entrypoint instance.
   */
  readonly ctx: ExecutionContext;

  /**
   * @description Cloudflare Worker environment bindings bound to the entrypoint instance.
   */
  readonly env: EnvironmentType;
};

/**
 * @description Augmentation shape attached to `globalThis` so Node-externalized `@cloudflare/workers-oauth-provider`
 * and Vite-transformed `src/workers/auth-server.ts` share the exact same `WorkerEntrypoint` base class and
 * Cloudflare runtime compatibility flags.
 */
interface CloudflareTestGlobalState {
  /**
   * @description Shared `WorkerEntrypoint` mock constructor exposed to both ESM hooks and `vi.mock`.
   */
  __cloudflareMockWorkerEntrypoint?: WorkerEntrypointConstructor;

  /**
   * @description Guard flag preventing duplicate `node:module` `registerHooks` installation across test suites.
   */
  __cloudflareModuleHooksInstalled?: boolean;

  /**
   * @description Cloudflare Worker runtime global object exposing `compatibilityFlags`.
   */
  Cloudflare?: {
    /**
     * @description Runtime compatibility flags read by `@cloudflare/workers-oauth-provider`.
     */
    compatibilityFlags: {
      /**
       * @description Enables Client ID Metadata Document (CIMD) discovery and outbound public metadata fetching.
       */
      global_fetch_strictly_public: boolean;
    };
  };
}

/**
 * @description Synthetic module URL returned by the `node:module` `resolve` hook for `"cloudflare:workers"`.
 */
const CLOUDFLARE_WORKERS_MOCK_URL = "cloudflare-mock:workers";

/**
 * @description In-process `WorkerEntrypoint` base class emulating Cloudflare Workers RPC entrypoints under Vitest Node.
 * @template EnvironmentType Worker environment bindings interface type.
 */
export class MockWorkerEntrypoint<EnvironmentType = unknown> {
  /**
   * @description Cloudflare Worker execution context passed to the entrypoint constructor.
   */
  public readonly ctx: ExecutionContext;

  /**
   * @description Cloudflare Worker environment bindings passed to the entrypoint constructor.
   */
  public readonly env: EnvironmentType;

  /**
   * @description Initializes a new MockWorkerEntrypoint instance with execution context and environment bindings.
   * @param executionContext Cloudflare Worker execution context.
   * @param environment Cloudflare Worker environment bindings.
   */
  public constructor(executionContext: ExecutionContext, environment: EnvironmentType) {
    this.ctx = executionContext;
    this.env = environment;
  }
}

/**
 * @description Installs the shared `WorkerEntrypoint` class, `Cloudflare.compatibilityFlags.global_fetch_strictly_public`,
 * and Node ESM `registerHooks` interceptor for `"cloudflare:workers"` so both Vite-transformed source modules and
 * Node-externalized `@cloudflare/workers-oauth-provider` operate identically under Vitest `environment: "node"`.
 * @returns The shared `MockWorkerEntrypoint` constructor.
 */
export function installCloudflareWorkersRuntimeShim(): WorkerEntrypointConstructor {
  const globalState = globalThis as unknown as CloudflareTestGlobalState;

  const entrypointClass: WorkerEntrypointConstructor = globalState.__cloudflareMockWorkerEntrypoint ?? MockWorkerEntrypoint;
  globalState.__cloudflareMockWorkerEntrypoint = entrypointClass;

  globalState.Cloudflare = {
    compatibilityFlags: {
      global_fetch_strictly_public: true,
    },
  };

  if (!globalState.__cloudflareModuleHooksInstalled) {
    const processReference = (globalThis as unknown as GlobalProcessWithBuiltinLoader).process;
    const nodeModuleLoader = processReference?.getBuiltinModule?.("node:module");
    if (nodeModuleLoader && typeof nodeModuleLoader.registerHooks === "function") {
      nodeModuleLoader.registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "cloudflare:workers") {
            return {
              url: CLOUDFLARE_WORKERS_MOCK_URL,
              shortCircuit: true,
            };
          }
          return nextResolve(specifier, context);
        },
        load(moduleUrl, context, nextLoad) {
          if (moduleUrl === CLOUDFLARE_WORKERS_MOCK_URL) {
            return {
              format: "module",
              shortCircuit: true,
              source: "export const WorkerEntrypoint = globalThis.__cloudflareMockWorkerEntrypoint;\n",
            };
          }
          return nextLoad(moduleUrl, context);
        },
      });
    }
    globalState.__cloudflareModuleHooksInstalled = true;
  }

  return entrypointClass;
}
