import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { InfoDependencies } from './info-dependencies.ts';

interface PackageJson {
  readonly dependencies?: Readonly<Record<string, string>>;
}

interface LockFile {
  readonly packages?: Readonly<Record<string, { readonly version?: string } | undefined>>;
}

/**
 * The runtime dependencies of the application for `/infra/info`: the ranges its package.json
 * names, or the versions the lock file resolved (`node_modules` when the image has no lock
 * file). Read once; they never change while the process runs.
 */
export interface ServiceDependencies {
  /** The dependencies as `mode` says; `undefined` for `none` or without a package.json. */
  read(mode: InfoDependencies): Readonly<Record<string, string>> | undefined;
  /** Forgets what was read and reads from `main` next time. Only for tests. */
  $testReset(main?: string): void;
}

class ServiceDependenciesImpl implements ServiceDependencies {
  private _main: string | undefined = process.argv[1];
  private _root: string | null | undefined;
  private readonly _read = new Map<
    InfoDependencies,
    Readonly<Record<string, string>> | undefined
  >();

  read(mode: InfoDependencies): Readonly<Record<string, string>> | undefined {
    if (mode === 'none') {
      return undefined;
    }
    if (!this._read.has(mode)) {
      this._read.set(mode, this._load(mode));
    }
    return this._read.get(mode);
  }

  $testReset(main: string | undefined = process.argv[1]): void {
    this._main = main;
    this._root = undefined;
    this._read.clear();
  }

  private _load(mode: 'declared' | 'resolved'): Readonly<Record<string, string>> | undefined {
    const root = this._rootOf();
    const declared =
      root === undefined
        ? undefined
        : (this._json(join(root, 'package.json')) as PackageJson | undefined)?.dependencies;
    if (root === undefined || declared === undefined) {
      return undefined;
    }
    if (mode === 'declared') {
      return Object.freeze({ ...declared });
    }
    const lock = this._lockOf(root);
    const resolved: Record<string, string> = {};
    for (const [name, range] of Object.entries(declared)) {
      resolved[name] =
        lock?.packages?.[`node_modules/${name}`]?.version ?? this._installed(root, name) ?? range;
    }
    return Object.freeze(resolved);
  }

  /**
   * The folder of the application's package.json: the first one upwards from the main script,
   * skipping `node_modules`, as `systemInfo` of `@leyyo/core` finds it.
   */
  private _rootOf(): string | undefined {
    if (this._root === undefined) {
      this._root = null;
      for (
        let dir = this._main === undefined ? undefined : dirname(this._main);
        dir !== undefined && dir !== dirname(dir);
        dir = dirname(dir)
      ) {
        if (!dir.split(sep).includes('node_modules') && existsSync(join(dir, 'package.json'))) {
          this._root = dir;
          break;
        }
      }
    }
    return this._root ?? undefined;
  }

  /** The lock file of the application, or of the monorepo above it. */
  private _lockOf(root: string): LockFile | undefined {
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      const lock = this._json(join(dir, 'package-lock.json')) as LockFile | undefined;
      if (lock !== undefined) {
        return lock;
      }
    }
    return undefined;
  }

  /** The version in `node_modules/{name}/package.json`, looked up from `root` upwards. */
  private _installed(root: string, name: string): string | undefined {
    for (let dir = root; dir !== dirname(dir); dir = dirname(dir)) {
      const version = (
        this._json(join(dir, 'node_modules', name, 'package.json')) as
          { readonly version?: string } | undefined
      )?.version;
      if (version !== undefined) {
        return version;
      }
    }
    return undefined;
  }

  private _json(file: string): unknown {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch {
      return undefined;
    }
  }
}

/** The runtime dependencies of the application. */
export const serviceDependencies: ServiceDependencies = new ServiceDependenciesImpl();
