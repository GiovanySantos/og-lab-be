import {
  ZoomAuthError,
  ZoomCircuitOpenError,
  ZoomNetworkError,
  ZoomRateLimitError,
  ZoomResourceRateLimitError,
  ZoomResponseError,
  ZoomServerError,
  ZoomTimeoutError,
  ZoomUncertainOutcomeError,
} from '../zoom-api-port.js';

describe('Zoom port errors', () => {
  it('gives every Zoom error a fixed text with no URL', () => {
    const errors: Error[] = [
      new ZoomTimeoutError(),
      new ZoomNetworkError(),
      new ZoomServerError(),
      new ZoomRateLimitError(),
      new ZoomResourceRateLimitError(),
      new ZoomCircuitOpenError(),
      new ZoomAuthError(),
      new ZoomResponseError(),
    ];

    expect(errors.map(({ message }) => message)).toEqual([
      'A Zoom call timed out.',
      'A Zoom call failed before a response arrived.',
      'Zoom answered with a server error.',
      'Zoom rate-limited the account.',
      'Zoom rate-limited this registrant or resource.',
      'Zoom calls are paused by the circuit breaker.',
      'The Zoom access token request failed.',
      'Zoom returned an unexpected response.',
    ]);
  });

  it('marks only timeouts, network errors and 5xx as uncertain outcomes', () => {
    expect(new ZoomTimeoutError()).toBeInstanceOf(ZoomUncertainOutcomeError);
    expect(new ZoomNetworkError()).toBeInstanceOf(ZoomUncertainOutcomeError);
    expect(new ZoomServerError()).toBeInstanceOf(ZoomUncertainOutcomeError);

    for (const certain of [
      new ZoomRateLimitError(),
      new ZoomResourceRateLimitError(),
      new ZoomCircuitOpenError(),
      new ZoomAuthError(),
      new ZoomResponseError(),
    ]) {
      expect(certain).not.toBeInstanceOf(ZoomUncertainOutcomeError);
    }
  });
});
