# Agent Engineering Guidelines & Architecture Rules

This document defines the strict engineering standards, architectural constraints, and coding rules that every AI agent and developer MUST follow when implementing or refactoring code in this repository.

---

## 1. Architectural Principles: Clean Architecture & Modular Separation

All code additions and refactorings must adhere to Clean Architecture principles with explicit separation of concerns:

1. **Domain & Core Types**:
   - High-level business contracts, models, and domain interfaces (e.g., `ActionRecord`, status enums, tool schemas) must remain decoupled from specific HTTP transport frameworks and low-level SDK details.
   - Domain invariants and state transitions (e.g., `Hold` ➔ `Approved` / `Rejected` / `Expired`) must be explicitly enforced.

2. **Application & Use Cases**:
   - The tool execution dispatcher, Human-in-the-Loop (HITL) approval orchestration, and state transition handlers represent application use cases.
   - Interceptors for write actions must abstract away the persistence and notification mechanism.

3. **Infrastructure & Outbound Adapters**:
   - Concrete network clients (`AzureDevOpsClient`, `TelegramClient`), database persistence (`Cloudflare D1`, in-memory fallback), and cryptographic utilities (`signToken`, `verifyToken`) belong strictly in infrastructure layers.
   - Technical retry logic, API error unwrapping, and external REST protocols must be encapsulated within adapter methods.

4. **Presentation & Inbound Driving Ports**:
   - MCP protocol handlers (JSON-RPC `tools/list`, `tools/call`), Streamable HTTP/SSE endpoints, OAuth 2.0 authorization server endpoints, and Telegram Webhook callback routes serve as transport boundaries.
   - Controllers and request listeners must validate input structures, handle authentication, and delegate immediately to application dispatchers.

---

## 2. Documentation & Commenting Standards

1. **Exhaustive TSDoc / JSDoc Coverage**:
   - **Every** class, interface, type alias, enum, constructor, method, function, property, and constant — **including `private`, `protected`, and internal helpers** — MUST have complete TSDoc documentation comments (`/** ... */`).
   - Functions and methods must document:
     - `@description`: Concise explanation of intent and side effects.
     - `@param`: Explicit description and context for every parameter.
     - `@returns`: Structure and semantics of returned values.
     - `@throws`: Documented exceptions and failure scenarios.
   - Property and field comments must clearly explain purpose and valid states.

2. **Clarification of Complex Logic**:
   - Any non-trivial logic, edge case workarounds (such as stream backpressure, OAuth PKCE exchange, base64url padding, Telegram signature verification, or JSON Patch construction) MUST include clear inline explanatory comments explaining the _why_, not just the _what_.

3. **Language Consistency**:
   - **All code, type definitions, identifiers, TSDoc comments, inline comments, and commit messages MUST be written exclusively in English**.
   - User-facing notification strings (such as interactive Telegram message templates) may contain user-requested localizations (e.g., Vietnamese), but internal explanations and documentation surrounding them must remain English.

---

## 3. Naming Conventions & Code Style

1. **Zero Abbreviations**:
   - Do NOT use abbreviations, shortened tokens, or cryptic acronyms.
   - Examples:
     - `pullRequestId` instead of `prId` or `pr`
     - `repositoryName` or `repositoryId` instead of `repo`
     - `actionRecord` instead of `rec` or `act`
     - `commentContent` instead of `msg` or `txt`
     - `configuration` instead of `cfg`
     - `parameter` instead of `param` or `p`

2. **Self-Descriptive & Concise**:
   - Identifiers must be self-explanatory, contextually clear, and natural to read without being redundantly verbose.
   - Use standard TypeScript camelCase for variables, properties, and functions.
   - Use PascalCase for classes, interfaces, types, and enums.
   - Use UPPER_SNAKE_CASE for global constants and environment variable names.

3. **Strict Type Safety**:
   - Avoid using `any`. Always define explicit TypeScript interfaces or utility types for payload structures, external API responses, and database rows.
   - Maintain strict null checks (`strict: true`).

4. **No Hardcoded Strings or Magic Numbers**:
   - **Prohibit** inline hardcoded string literals (such as status values, HTTP header names, route paths, error codes, protocol identifiers, or configuration keys) and magic numbers (such as timeouts, byte limits, TTLs, or HTTP status codes) in application, domain, infrastructure, or presentation logic.
   - **Require** using explicit `enum`s (or `as const` constant maps) and named `UPPER_SNAKE_CASE` constants for all fixed values.
   - **Centralized & Modular Organization**: Constants and enums MUST be centrally managed and organized into logical, well-structured files (e.g., dedicated `constants/` directories or domain/layer-specific `*.constants.ts` and `*.enum.ts` modules) rather than scattered or duplicated across files.

5. **Formatting & Invariants**:
   - Indentation: Exactly 2 or 4 spaces (consistent with the project file).
   - Character Encoding: UTF-8 without BOM.
   - Line Endings: Standard POSIX `\n` (LF) with a single final newline.

---

## 4. Authoritative Documentation & Research Rules

1. **MCP Version Specifications (`docs/` & Official Website)**:
   - For all Model Context Protocol (MCP) version specifications, wire formats, headers, error codes, and lifecycle rules, agents **MUST** read the repository's [`docs/`](./docs/README.md) harness and the official MCP specification website (`https://modelcontextprotocol.io/`).
   - **Do NOT** infer, extrapolate, or rely on internal/prior knowledge, as MCP revisions differ significantly and assumptions cause specification violations.

2. **Cloudflare Libraries & Runtime APIs**:
   - When researching functions, types, or behaviors of Cloudflare libraries and Workers APIs (e.g., `agents`, `@cloudflare/workers-oauth-provider`, D1, KV, Service Bindings), agents **MUST** consult the official Cloudflare documentation on the official website.
   - **Do NOT** read files inside `node_modules/` unnecessarily, as this wastes context tokens. Only inspect `node_modules/` as a last resort if official documentation is missing or ambiguous.
