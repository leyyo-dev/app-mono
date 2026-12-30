import type { ConfigSchemaField } from '@leyyo/app-types';
import {
  fieldsOf,
  formatType,
  resolveType,
  type ChangeSection,
  type FieldSpec,
  type RuleScope,
  type TypeNode,
} from '@leyyo/core';

/** Keywords of JSON Schema. */
type Keywords = Readonly<Record<string, unknown>>;

/** The property of types and validators that gives their part of a JSON Schema. */
const PROPERTY = 'json-schema';

/** A URL that holds a user and a password: `amqp://guest:guest@localhost`. */
const URL_CREDENTIALS = /:\/\/[^/\s@]*:[^/\s@]*@/;

/** Describes the fields of a section for a config server, from what the code says already. */
export interface SchemaDescriber {
  /** The fields of `section`, each with its type, limits and default; `open` are those that change. */
  describe(section: ChangeSection, open: ReadonlySet<string>): readonly ConfigSchemaField[];
}

class SchemaDescriberImpl implements SchemaDescriber {
  describe(section: ChangeSection, open: ReadonlySet<string>): readonly ConfigSchemaField[] {
    const specs = new Map(fieldsOf(section.cls).map((f) => [f.name, f] as const));
    const defaults = this._defaultsOf(section);
    return section.fields.map((field) => {
      const spec = specs.get(field.field);
      const limits = spec === undefined ? {} : this._limitsOf(section, spec);
      const value = defaults[field.field];
      return {
        ...field,
        isOpen: open.has(field.field),
        ...(spec === undefined ? {} : { type: formatType(spec.node) }),
        ...(Object.keys(limits).length === 0 ? {} : { limits }),
        ...(field.isSecret || !this._isShown(value) ? {} : { default: value }),
      };
    });
  }

  /** The values the class gives its fields; none when it cannot be made without arguments. */
  private _defaultsOf(section: ChangeSection): Readonly<Record<string, unknown>> {
    try {
      return new (section.cls as unknown as new () => Record<string, unknown>)();
    } catch {
      return {};
    }
  }

  /** Whether a default may leave the process: plain values only, so no nested secret goes along. */
  private _isShown(value: unknown): boolean {
    if (Array.isArray(value)) {
      return value.every((i) => !Array.isArray(i) && this._isShown(i));
    }
    return (
      value === null ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && !URL_CREDENTIALS.test(value))
    );
  }

  private _limitsOf(section: ChangeSection, spec: FieldSpec): Keywords {
    const node = this._valueOf(spec.node);
    if (node === undefined) {
      return {};
    }
    const rules = (scope: RuleScope): Keywords =>
      Object.assign(
        {},
        ...spec.validators
          .filter((v) => v.scope === scope)
          .map((v) =>
            this._partOf(() =>
              v.spec.properties?.[PROPERTY]?.(v.options, {
                direction: 'input',
                owner: section.cls,
                field: spec.name,
                scope,
                node,
              }),
            ),
          ),
      ) as Keywords;
    const item = this._itemOf(node);
    const items = item === undefined ? {} : { ...this._typeOf(item), ...rules('items') };
    return {
      ...this._typeOf(node),
      ...rules('self'),
      ...(Object.keys(items).length === 0 ? {} : { items }),
    };
  }

  /** The type without `undefined` and `null`; `undefined` when several types are left. */
  private _valueOf(node: TypeNode): TypeNode | undefined {
    if (node.kind !== 'union') {
      return node;
    }
    const items = node.items.filter((i) => !this._isNothing(i));
    return items.length === 1
      ? items[0]
      : items.every((i) => i.kind === 'literal')
        ? { ...node, items }
        : undefined;
  }

  private _isNothing(node: TypeNode): boolean {
    return ['undefined', 'null'].includes(formatType(node));
  }

  private _itemOf(node: TypeNode): TypeNode | undefined {
    if (node.kind === 'array') {
      return node.item;
    }
    return node.kind === 'ref' && ['List', 'Array'].includes(node.name) ? node.args[0] : undefined;
  }

  /** What the type alone says: the values of literals, the schema of a named type. */
  private _typeOf(node: TypeNode): Keywords {
    if (node.kind === 'literal') {
      return { enum: [node.value] };
    }
    if (node.kind === 'union') {
      const values = node.items.flatMap((i) => (i.kind === 'literal' ? [i.value] : []));
      return values.length === node.items.length ? { enum: values } : {};
    }
    if (node.kind === 'array') {
      return { type: 'array' };
    }
    if (node.kind !== 'ref') {
      return {};
    }
    return this._partOf(() =>
      resolveType(node.name).properties?.[PROPERTY]?.(node.args, { direction: 'input' }),
    );
  }

  /** The keywords of a part; the notes of leyyo (`x-leyyo`) and a part that fails say nothing. */
  private _partOf(read: () => Keywords | undefined): Keywords {
    try {
      return Object.fromEntries(Object.entries(read() ?? {}).filter(([k]) => !k.startsWith('x-')));
    } catch {
      return {};
    }
  }
}

/** Describes the sections of `schema()` (not exported from the package). */
export const schemaDescriber: SchemaDescriber = new SchemaDescriberImpl();
