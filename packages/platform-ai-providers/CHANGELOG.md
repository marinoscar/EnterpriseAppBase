# @marinoscar/platform-ai-providers

## 0.1.0-next.48

## 0.1.0-next.47

## 0.1.0-next.46

## 0.1.0-next.45

## 0.1.0-next.44

## 0.1.0-next.43

## 0.1.0-next.42

## 0.1.0-next.41

## 0.1.0-next.40

## 0.1.0-next.39

## 0.1.0-next.38

## 0.1.0-next.37

## 0.1.0-next.36

## 0.1.0-next.35

## 0.1.0-next.34

## 0.1.0-next.33

## 0.1.0-next.32

## 0.1.0-next.31

### Patch Changes

- eeab518: OpenAI models of GPT-6 and every later generation (`gpt-6-luna`, `gpt-6.1-sol`, `gpt-7-mini`, ...) are classified like GPT-5 (reasoning, multimodal; `-chat` variants as chat), instead of arriving `unclassified` with no capability and unable to be enabled. The starter's `PrismaService` gains `forOrg`, which the AI, storage and credentials slices call through `PLATFORM_PRISMA`; without it, an app started from the starter fails the AI usage report with "this.prisma.forOrg is not a function". A starter test pins every method the slices call on the port.

## 0.1.0-next.30

## 0.1.0-next.29

## 0.1.0-next.28

## 0.1.0-next.27

## 0.1.0-next.26

## 0.1.0-next.25

## 0.1.0-next.24

## 0.1.0-next.23

## 0.1.0-next.22

## 0.1.0-next.21

## 0.1.0-next.20

## 0.1.0-next.19

## 0.1.0-next.18

## 0.1.0-next.17

## 0.1.0-next.16

## 0.1.0-next.15

## 0.1.0-next.14

## 0.1.0-next.13

## 0.1.0-next.12

## 0.1.0-next.11

## 0.1.0-next.10

## 0.1.0-next.9

## 0.1.0-next.8

## 0.1.0-next.7

## 0.1.0-next.6

### Minor Changes

- e1ca08c: New package `@marinoscar/platform-ai-providers` (#991): the five AI provider adapters (OpenAI, OpenAI-compatible, Azure OpenAI, Anthropic, Gemini) and the provider-agnostic core they implement, runnable in a plain Node process (no Nest, no database, no OpenTelemetry SDK). Subpaths: `.` (core types, `AiProviderAdapter` and its ports, `AiError` and its codes, capabilities, structured output, tools, hosted tools, conversation helpers, media and file-input types, `parseRetryAfterMs`, and the structural `AiLogger` and `AiTracer` ports), `./openai`, `./anthropic`, `./gemini`, and `./<provider>/testing` (mock transports and fixtures). `zod` is a required peer; each SDK is an optional peer loaded only by its subpath. Each adapter is built with `create*Adapter({ clients?, logger?, tracer? })`; without a tracer no span is started. API: `@marinoscar/platform-api/ai` keeps every exported name and type: it re-exports the core, its provider classes are now Nest subclasses of the lean adapters and client factories (same constructors, injection tokens, logger names and `ai.provider.call` spans), and `AiError` is still an `HttpException` with `toRateLimitError()` (the platform splices `HttpException` into its prototype chain when `ai/core/ai-error` loads). `parseRetryAfterMs` moved to the new package and `@marinoscar/platform-api/jobs` re-exports it. The `ai-no-sdk-leak` suite gains `aiProvidersPackageSdkDirs` and accepts a list of `sdkOwner` manifests; the platform package's own provider folders now import no SDK. Back-compat: no route, shape, id or behaviour changes; the platform package still depends on the three SDKs so an app gets them installed.
