import {setTimeout as wait} from 'node:timers/promises';

// An active worker may be refreshing the same account immediately after
// startup. Retry only a proven pre-I/O advisory-lock conflict. A provider,
// storage or validation error is not equivalent and remains fail-closed.
const backoff = [200, 500, 1000, 2000, 4000];
export async function retryRefreshLock(work, isBusy, sleep=wait) {
 for (let attempt=0;;attempt++) {
  try { return await work(); }
  catch (error) {
   if (!isBusy(error) || attempt===backoff.length) throw error;
   await sleep(backoff[attempt]);
  }
 }
}
