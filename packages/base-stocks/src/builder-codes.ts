import { Attribution } from 'ox/erc8021';

export function builderCodeSuffix(code: string) {
  if (!/^bc_[a-z0-9]+$/.test(code))
    throw new Error('Invalid Base Builder Code');
  return Attribution.toDataSuffix({ codes: [code] });
}
