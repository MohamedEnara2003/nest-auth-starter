import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

/**
 * Property-level mutual-exclusion validator modeled on `second-factor.decorator.ts`.
 * Rejects the decorated property when both it and `otherProperty` are defined.
 */
export function MutuallyExclusive(
  otherProperty: string,
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: 'mutuallyExclusive',
      target: object.constructor,
      propertyName,
      constraints: [otherProperty],
      options: {
        message: 'validation.cursor.exclusive',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const [relatedPropertyName] = args.constraints as [string];
          const relatedValue = (args.object as Record<string, unknown>)[
            relatedPropertyName
          ];
          return value === undefined || relatedValue === undefined;
        },
        defaultMessage(): string {
          return 'validation.cursor.exclusive';
        },
      },
    });
  };
}
