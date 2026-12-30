import {log, query} from '../../core/utils.mjs';
import {discard} from '../../core/discard.mjs';
import {api} from '../../core/api.js';

const apiBridge = typeof api === 'undefined' ? null : api;

function enable() {
  log('unloaded.install is called');

  // Firefox only has discarded tabs not unloaded
  const isFirefox = /Firefox/.test(navigator.userAgent);
  if (isFirefox) {
    return;
  }

  query({status: 'unloaded'}).then(tbs => {
    if (apiBridge && apiBridge.active()) {
      apiBridge.automatic(tbs, {trigger: 'automatic'});
    }
    else {
      tbs.forEach(tb => discard(tb));
    }
  });
}
function disable() {
  log('unloaded.disable is called');
}

export default {
  enable,
  disable
};
