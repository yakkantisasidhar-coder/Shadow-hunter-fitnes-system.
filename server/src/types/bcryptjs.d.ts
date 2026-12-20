// Declaration file for bcryptjs when @types/bcryptjs is not resolved
declare module 'bcryptjs' {
  interface Bcrypt {
    hash(password: string, saltRounds: number): Promise<string>;
    compare(password: string, hash: string): Promise<boolean>;
    genSaltSync(rounds?: number): string;
    hashSync(password: string, salt: string | number): string;
  }
  const bcrypt: Bcrypt;
  export default bcrypt;
}
