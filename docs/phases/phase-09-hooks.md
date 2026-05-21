# Phase 9 — Hooks + Workers

## Goal
Build the hooks system that auto-triggers actions on VS Code events, and background workers that run automatically.

## What You're Building

```
src/hooks/
├── hooks-daemon.ts
├── hook-registry.ts
├── hooks/
│   ├── pre-edit.ts
│   ├── post-edit.ts
│   ├── pre-command.ts
│   └── post-command.ts
├── workers/
│   ├── audit-worker.ts
│   ├── optimize-worker.ts
│   ├── testgap-worker.ts
│   ├── docs-worker.ts
│   ├── memory-worker.ts
│   ├── security-worker.ts
│   ├── learning-worker.ts
│   └── consolidation-worker.ts
└── types.ts
```

## How Hooks Work

```
VS Code Extension detects: file saved (auth.ts)
    │
    ▼
Extension calls MCP tool: hooks/post-edit { file: 'auth.ts' }
    │
    ▼
Hook Registry fires all registered post-edit hooks
    │
    ├── security-worker: scan auth.ts for vulnerabilities
    ├── testgap-worker: check if auth.ts has test coverage
    └── memory-worker: store "auth.ts was modified" in memory
    │
    ▼
Results returned to extension
Extension shows notification: "2 security issues found in auth.ts"
```

## Step 1 — Types (types.ts)

```typescript
type HookEvent =
  | 'pre-edit'
  | 'post-edit'
  | 'pre-command'
  | 'post-command'
  | 'file-save'
  | 'file-create'
  | 'file-delete'
  | 'session-start'
  | 'session-end'
  | 'agent-spawn'
  | 'agent-complete'
  | 'task-create'
  | 'task-complete'

interface Hook {
  id: string
  event: HookEvent
  name: string
  description: string
  handler: (context: HookContext) => Promise<HookResult>
  enabled: boolean
  priority: number  // lower = runs first
}

interface HookContext {
  event: HookEvent
  file?: string
  command?: string
  agentId?: string
  taskId?: string
  metadata?: Record<string, unknown>
}

interface HookResult {
  hookId: string
  success: boolean
  output?: unknown
  error?: string
  duration: number
}

type WorkerType =
  | 'audit'
  | 'optimize'
  | 'testgap'
  | 'docs'
  | 'memory'
  | 'security'
  | 'learning'
  | 'consolidation'

interface WorkerConfig {
  type: WorkerType
  trigger: 'manual' | 'scheduled' | 'event'
  schedule?: string   // cron expression for scheduled workers
  event?: HookEvent   // event that triggers this worker
  enabled: boolean
}
```

## Step 2 — Hook Registry (hook-registry.ts)

```typescript
class HookRegistry {
  private hooks: Map<HookEvent, Hook[]>

  register(hook: Hook): void
  unregister(hookId: string): void
  enable(hookId: string): void
  disable(hookId: string): void

  // Fire all hooks for an event
  async fire(event: HookEvent, context: HookContext): Promise<HookResult[]>

  list(event?: HookEvent): Hook[]
  getStats(): HookStats
}
```

Firing behavior:
- Hooks sorted by priority (lower number = runs first)
- All hooks for an event run in parallel
- Results collected and returned
- Failed hooks don't block other hooks

## Step 3 — Built-in Hooks

### pre-edit.ts
Fires BEFORE a file is edited:
```typescript
// Check if file is protected
// Load relevant memories for the file
// Inject SONA context for the edit
```

### post-edit.ts
Fires AFTER a file is edited:
```typescript
// Store "file X was edited" in memory
// Trigger security scan if security-sensitive file
// Update SONA trajectory with edit action
// Check for test gaps
```

### pre-command.ts
Fires BEFORE a command runs:
```typescript
// Validate command safety
// Load relevant context
// Check if command needs agent assistance
```

### post-command.ts
Fires AFTER a command runs:
```typescript
// Store command result in memory
// Update SONA with command outcome
// Trigger follow-up workers if needed
```

## Step 4 — Background Workers

### audit-worker.ts
```typescript
class AuditWorker {
  // Trigger: scheduled (every 30 min) or post-edit
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Spawn security agent
    // Scan recently modified files
    // Store findings in memory
    // Return summary
  }
}
```

### testgap-worker.ts
```typescript
class TestGapWorker {
  // Trigger: post-edit on non-test files
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Check if edited file has corresponding test file
    // Analyze test coverage
    // Report missing tests
    // Optionally spawn tester agent to write missing tests
  }
}
```

### optimize-worker.ts
```typescript
class OptimizeWorker {
  // Trigger: scheduled (daily)
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Analyze recent code changes
    // Identify optimization opportunities
    // Store suggestions in memory
  }
}
```

### docs-worker.ts
```typescript
class DocsWorker {
  // Trigger: post-edit on source files
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Check if edited functions have JSDoc
    // Generate missing documentation
    // Update README if needed
  }
}
```

### memory-worker.ts
```typescript
class MemoryWorker {
  // Trigger: post-edit, post-command
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Store event in memory with context
    // Tag with file, agent, task info
  }
}
```

### learning-worker.ts
```typescript
class LearningWorker {
  // Trigger: scheduled (every hour)
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Run SONA learning cycle
    // Consolidate patterns
    // Update confidence scores
  }
}
```

### consolidation-worker.ts
```typescript
class ConsolidationWorker {
  // Trigger: scheduled (daily)
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Merge duplicate memories
    // Remove expired memories
    // Summarize old memories
  }
}
```

### security-worker.ts
```typescript
class SecurityWorker {
  // Trigger: post-edit on sensitive files (auth, config, env)
  async run(context: WorkerContext): Promise<WorkerResult> {
    // Run security scan on file
    // Check for hardcoded secrets
    // Check for injection vulnerabilities
    // Store findings
  }
}
```

## Step 5 — Hooks Daemon (hooks-daemon.ts)

The daemon that manages all hooks and workers:

```typescript
class HooksDaemon {
  constructor(
    private registry: HookRegistry,
    private workers: Map<WorkerType, Worker>
  )

  async start(): Promise<void>
  async stop(): Promise<void>

  // Register all built-in hooks
  private registerBuiltInHooks(): void

  // Register all workers
  private registerWorkers(): void

  // Schedule periodic workers
  private scheduleWorkers(): void

  // Fire a hook event (called by MCP tools or VS Code extension)
  async fireEvent(event: HookEvent, context: HookContext): Promise<HookResult[]>

  // Manually dispatch a worker
  async dispatchWorker(type: WorkerType, context?: object): Promise<WorkerResult>

  getStatus(): DaemonStatus
}
```

## Wire into MCP Tools

Update `hooks-tools.ts`:

```typescript
// hooks/post-edit handler
handler: async (input, ctx) => {
  const results = await hooksDaemon.fireEvent('post-edit', {
    event: 'post-edit',
    file: input.file,
    metadata: input.metadata,
  })
  return { fired: results.length, results }
}

// worker/dispatch handler
handler: async (input, ctx) => {
  const result = await hooksDaemon.dispatchWorker(input.workerType, input.context)
  return result
}
```

## Wire into VS Code Extension (Preview)

In the extension (Phase 14), wire VS Code events to hooks:

```typescript
// When file is saved
vscode.workspace.onDidSaveTextDocument(async (doc) => {
  await mcpClient.call('hooks/post-edit', { file: doc.fileName })
})

// When file is about to be edited
vscode.workspace.onWillSaveTextDocument(async (event) => {
  await mcpClient.call('hooks/pre-edit', { file: event.document.fileName })
})
```

## Testing Phase 9

```typescript
// Register a test hook
hookRegistry.register({
  id: 'test-hook',
  event: 'post-edit',
  name: 'Test Hook',
  description: 'Test',
  handler: async (ctx) => ({ hookId: 'test-hook', success: true, duration: 10 }),
  enabled: true,
  priority: 1,
})

// Fire the event
const results = await hooksDaemon.fireEvent('post-edit', { event: 'post-edit', file: 'auth.ts' })
assert(results.length > 0)
assert(results[0].success === true)

// Dispatch worker manually
const workerResult = await hooksDaemon.dispatchWorker('audit')
assert(workerResult.success === true)

// Verify memory worker stored the event
const memories = await memoryBackend.query({ type: 'context' })
assert(memories.some(m => m.content.includes('auth.ts')))
```

## Acceptance Criteria

- [ ] All 4 built-in hooks registered and firing
- [ ] All 8 workers implemented and runnable
- [ ] Hooks fire in priority order
- [ ] Failed hooks don't block others
- [ ] Workers run in background without blocking
- [ ] Scheduled workers run on schedule
- [ ] hooks/* MCP tools use real HooksDaemon
- [ ] worker/* MCP tools use real workers
- [ ] All tests pass

## Next Phase

Once Phase 9 is complete → [Phase 10: Security](phase-10-security.md)
