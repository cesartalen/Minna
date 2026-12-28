// Gives its `minna` to the tests, so that they can use the powers it was allowed.
export function start(minna) {
  window.outside = minna;
  return () => { window.outsideStopped = true; };
}
