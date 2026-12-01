const {
    parseISODate,
    checkUInt128gt0,
    wrapTransaction,
    insert,
    select,
    update,
    remove
} = require('./crud');

async function log({ source, target, operation, payload }) {
    console.warn('Replication missed: ', {
        source, target, operation, payload,
        log_date: new Date().toISOString(),
    });
    return { status: 200 };
}

module.exports.log = log;
