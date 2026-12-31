// Shared by both native apps. Loaded after the web app's script, whose functions it replaces where the
// browser version relied on web push or a fixed server address.
callFn = (body, auth) => syncCfg ? fetch(syncCfg.url + '/functions/v1/checkin', { method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Bearer ' + auth } : {}) }, body: JSON.stringify(body) }) : Promise.reject(new Error('not signed in'));

// Check-ins: this app asks by itself, so there is nothing to subscribe to. Off until turned on, so that
// the browser version and this app do not both ask on the same device.
const nativeCheckinsOn = () => localStorage.getItem(CI_KEY) === 'on';
renderCheckins = msg => {
  $('ciToggle').textContent = nativeCheckinsOn() ? 'Turn off' : 'Turn on';
  $('ciTest').style.display = nativeCheckinsOn() ? '' : 'none';
  $('ciStatus').textContent = msg || (nativeCheckinsOn() ? 'On in this app.' : 'Off in this app. Turn them off in the browser on this device first.');
};
function addSetting(html) { $('ciToggle').closest('.row2').insertAdjacentHTML('afterend', html); }
