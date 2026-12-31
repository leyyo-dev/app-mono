import { ErrorDef, InternalServerError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A field was asked of a secret (`name#field`) that is not a JSON object with that field as a
 * text, a number or a boolean: the secret is no JSON object, or the field is missing, `null`, an
 * object or an array. Neither the value nor the parse error appears: a parse error quotes the
 * text it read.
 */
@ErrorDef(FQN, {
  message: 'Secret {{secretName}} of {{store}} has no text, number or boolean field {{field}}',
})
export class SecretFormatError extends InternalServerError {}
