/**
 * A port's test double: each method a `jest.Mock` property, so a test may
 * pass `double.method` to `expect` without the unbound-method rule firing.
 */
export type MockOf<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? jest.Mock<R, A> : T[K];
};
