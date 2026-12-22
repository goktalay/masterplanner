'use strict';

// MAVLink ileti adı → numarası (REQUEST_MESSAGE / SET_MESSAGE_INTERVAL için; pencerede ileti tanımları yok)
const defs = require('../mav/mavdefs.json');

const byName = new Map(Object.values(defs.messages).map((m) => [m[1], m[0]]));
const msgId = (name) => byName.get(String(name)) ?? null;

module.exports = { name: 'fdinfo', create: () => ({ methods: { msgId } }), msgId };
