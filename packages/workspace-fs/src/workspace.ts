import { WorkspaceError, type WorkspaceBackend, type WorkspaceCapabilities, type WorkspaceFs, type WorkspaceFsPromises, type WorkspaceState } from './contracts.js';
import { WorkspaceOperations } from './operations.js';

export class WorkspaceBase implements WorkspaceFs {
  readonly capabilities: WorkspaceCapabilities;
  private status: WorkspaceState = 'idle';
  private generation = 0;
  private operations: WorkspaceOperations;
  private backend?: WorkspaceBackend;
  private opening: Promise<WorkspaceBackend> | undefined;
  private initialized: Promise<void> | undefined;
  private closing: Promise<void> | undefined;
  private active = 0;
  private drained: (() => void) | undefined;

  constructor(capabilities: WorkspaceCapabilities, private readonly open: () => Promise<WorkspaceBackend>) {
    this.capabilities = Object.freeze({ ...capabilities });
    this.operations = this.createOperations();
  }
  get state(): WorkspaceState { return this.status; }
  get promises(): WorkspaceFsPromises { return this.operations; }

  init(): Promise<void> {
    if (this.status === 'ready') return Promise.resolve();
    if (this.initialized && this.status === 'initializing') return this.initialized;
    if (this.status !== 'idle') return Promise.reject(this.unavailable());
    this.status = 'initializing';
    this.generation++;
    this.operations = this.createOperations();
    this.opening = Promise.resolve().then(() => this.open());
    this.initialized = this.opening.then(backend => {
      if (this.status !== 'initializing') throw this.unavailable();
      this.backend = backend;
      this.status = 'ready';
    }, error => {
      if (this.status === 'initializing') this.status = 'idle';
      throw error instanceof WorkspaceError ? error : new WorkspaceError('STORAGE_UNAVAILABLE');
    });
    return this.initialized;
  }

  dispose(): Promise<void> {
    if (this.status === 'idle') return Promise.resolve();
    if (this.closing && this.status === 'disposing') return this.closing;
    const pendingOpen = this.opening;
    this.status = 'disposing';
    const drain = this.active === 0 ? Promise.resolve() : new Promise<void>(resolve => { this.drained = resolve; });
    this.closing = Promise.resolve().then(async () => {
      const backend = this.backend ?? await pendingOpen?.catch(() => undefined);
      await drain;
      try {
        await backend?.close();
      } catch {
        this.status = 'cleanup-failed';
        throw new WorkspaceError('WORKSPACE_CLEANUP_FAILED');
      } finally {
        this.opening = undefined;
        this.initialized = undefined;
        if (backend) this.backend = backend;
      }
      delete this.backend;
      this.status = 'idle';
    });
    return this.closing;
  }

  private unavailable(): WorkspaceError {
    if (this.status === 'disposing') return new WorkspaceError('WORKSPACE_DISPOSING');
    if (this.status === 'cleanup-failed') return new WorkspaceError('WORKSPACE_CLEANUP_FAILED');
    return new WorkspaceError('WORKSPACE_NOT_READY');
  }
  private createOperations() {
    const generation = this.generation;
    return new WorkspaceOperations(async run => {
      if (generation !== this.generation || this.status !== 'ready' || !this.backend) throw this.unavailable();
      this.active++;
      try { return await run(this.backend); }
      catch (error) { throw error instanceof WorkspaceError ? error : new WorkspaceError('IO_FAILED'); }
      finally {
        if (--this.active === 0) { this.drained?.(); this.drained = undefined; }
      }
    }, this.capabilities.maxFileBytes);
  }
}
