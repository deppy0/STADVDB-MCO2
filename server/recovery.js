async function log({ source, target, operation, payload }) {
    console.warn('Replication missed: ', {
        source, target, operation, payload,
        log_date: new Date().toISOString(),
    });
    return { status: 200 };
}

module.exports.log = log;