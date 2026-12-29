// Finish installing an updated worker before booting a workspace against its
// SDK. Returning visitors may already have an older controller at page load.
export async function prepareServiceWorker() {
  const registration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  if (!registration.installing && !registration.waiting) await registration.update();
  const pending = registration.installing ?? registration.waiting;
  if (pending && pending.state !== 'activated') {
    await new Promise((resolve, reject) => {
      const changed = () => {
        if (pending.state === 'activated') {
          pending.removeEventListener('statechange', changed);
          resolve();
        } else if (pending.state === 'redundant') {
          pending.removeEventListener('statechange', changed);
          reject(new Error('The updated asset worker could not activate'));
        }
      };
      pending.addEventListener('statechange', changed);
      changed();
    });
  }
  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  }
}
