const srv: unknown = {}; if (typeof srv === 'object' && srv !== null && 'subscriptionManager' in srv) { console.log(srv.subscriptionManager); }
