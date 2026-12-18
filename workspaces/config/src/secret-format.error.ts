import { ErrorDef, InternalServerError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * A field was asked of a secret (`name#field`) that is not a JSON object with that field as text.
 * Neither the value nor the parse error appears: a parse error quotes the text it read.
 */
@ErrorDef(FQN, {
  message: 'Secret {{secret}} of {{store}} has no text field {{field}}',
})
export class SecretFormatError extends InternalServerError {}
