export const enumCheck = (column: string, enumObject: object): string =>
  `"${column}" IN (${(Object.values(enumObject) as string[])
    .map((value) => `'${value.replace(/'/g, "''")}'`)
    .join(', ')})`;
