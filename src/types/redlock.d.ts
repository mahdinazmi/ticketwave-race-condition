declare module "redlock" {
  import type { EventEmitter } from "node:events";
  import type { Redis, Cluster } from "ioredis";

  type Client = Redis | Cluster;

  export class ResourceLockedError extends Error {
    constructor(message: string);
  }

  export class ExecutionError extends Error {
    readonly attempts: ReadonlyArray<Promise<unknown>>;
    constructor(message: string, attempts: ReadonlyArray<Promise<unknown>>);
  }

  export class Lock {
    release(): Promise<unknown>;
    extend(duration: number): Promise<Lock>;
  }

  export interface Settings {
    driftFactor: number;
    retryCount: number;
    retryDelay: number;
    retryJitter: number;
    automaticExtensionThreshold: number;
  }

  export default class Redlock extends EventEmitter {
    constructor(clients: Iterable<Client>, settings?: Partial<Settings>);
    acquire(resources: string[], duration: number): Promise<Lock>;
    on(event: "error", listener: (err: Error) => void): this;
  }
}
