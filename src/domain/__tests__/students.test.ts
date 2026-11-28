import {
  authenticate,
  InvalidAccessTokenError,
  type Student,
} from '../students.js';

const student: Student = { id: 'b8c1f4e2-0000-4000-8000-000000000001', displayName: 'Ana Souza' };

describe('authenticate', () => {
  it('returns null without calling the verifier when there is no token', async () => {
    const verify = jest.fn<Promise<Student>, [string]>(() => Promise.resolve(student));

    await expect(authenticate({ verify }, null)).resolves.toBeNull();
    expect(verify).not.toHaveBeenCalled();
  });

  it('returns the student a valid token names', async () => {
    const verify = jest.fn<Promise<Student>, [string]>(() => Promise.resolve(student));

    await expect(authenticate({ verify }, 'token')).resolves.toBe(student);
    expect(verify).toHaveBeenCalledWith('token');
  });

  it('returns null when the token fails a check', async () => {
    const verify = (): Promise<Student> => Promise.reject(new InvalidAccessTokenError());

    await expect(authenticate({ verify }, 'token')).resolves.toBeNull();
  });

  it('rethrows a failure of the verification itself', async () => {
    const failure = new Error('JWKS unavailable');
    const verify = (): Promise<Student> => Promise.reject(failure);

    await expect(authenticate({ verify }, 'token')).rejects.toBe(failure);
  });
});
