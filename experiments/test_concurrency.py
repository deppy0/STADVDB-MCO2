"""
Run from the project root:   python -m experiments.test_concurrency

Case 1  read/read   T1 reads Node 1, T2 reads Node 3                  (trans_id 8)
Case 2  read/write  T2 writes on Node 1 (uncommitted), then Node 2;
                    T1 reads twice on Node 1                          (trans_id 1)
Case 3  write/write  two writers race for SELECT ... FOR UPDATE on Node 1,
                    then each updates Node 2                          (trans_id 1)

One CSV row per trial -> results/<timestamp>/*.csv  (12 rows per file)
"""
import csv
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

try:
    from experiments.db_config import pools
except ModuleNotFoundError:  # running directly from inside experiments/
    from db_config import pools

ISOLATION_LEVELS = ["READ UNCOMMITTED", "READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]
TRIALS_PER_LEVEL = 3

BASE = 1000.0
ADD_AMOUNT = 100.0
ONE_WRITE = BASE + ADD_AMOUNT          # 1100
TWO_WRITES = BASE + 2 * ADD_AMOUNT     # 1200

SLEEP = 2                    # time a transaction sits between its two steps
READ_DELAY = 1               # case 1: T2 starts this long after T1
WRITE_DELAY = 0.5            # case 2: T1 starts this long after the writer
BLOCKED_THRESHOLD_MS = 1000  # a first read slower than this was waiting on a lock

NODE_ROWS = { # node_id -> trans_ids it holds
    1: [1, 8],
    2: [1],
    3: [8]}

CSV_COLUMNS = [
    "trial", "isolation_level", "case_id",
    "t1_read_before", "t1_read_after", "lock_wait_ms",
    "final_node1_bal", "final_frag_bal", "outcome",
]
RESULTS_DIR = Path(__file__).resolve().parent / "results" / datetime.now().strftime("%Y%m%d_%H%M%S")
results = []

# ----------------------------------------------
# DB helpers
# ----------------------------------------------
@contextmanager
def open_session(node_id, level=None):
    conn = pools[node_id].get_connection()
    cursor = None
    try:
        if level:
            setter = conn.cursor()
            setter.execute(f"SET SESSION TRANSACTION ISOLATION LEVEL {level};")
            setter.close()
        cursor = conn.cursor(dictionary=True, buffered=True)
        yield conn, cursor
    finally:
        if cursor:
            cursor.close()
        try:
            conn.rollback()      # ends any open transaction: releases locks and snapshots
        finally:
            conn.close()         # always hand the connection back to the pool

def read_balance(cursor, trans_id, for_update=False):
    """One SELECT (optionally FOR UPDATE). Returns (balance, wait_ms); the timer covers the lock wait."""
    sql = "SELECT balance FROM trans_fact WHERE trans_id = %s" + (" FOR UPDATE" if for_update else "")
    started = time.monotonic()
    cursor.execute(sql, (trans_id,))
    row = cursor.fetchone()
    return float(row["balance"]) if row else None, round((time.monotonic() - started) * 1000, 1)


def add_to_balance(cursor, trans_id):
    cursor.execute("UPDATE trans_fact SET balance = balance + %s WHERE trans_id = %s;", (ADD_AMOUNT, trans_id))


def replicate_to_node2():
    """Second leg of a write. Not atomic with Node 1's commit (no 2PC)."""
    with open_session(2) as (conn, cursor):
        add_to_balance(cursor, 1)
        conn.commit()

def read_final_balances():
    finals = []
    for node_id in (1, 2):
        with open_session(node_id) as (_, cursor):
            finals.append(read_balance(cursor, 1)[0])
    return finals

def reset_experiment_data():
    for node_id, trans_ids in NODE_ROWS.items():
        with open_session(node_id) as (conn, cursor):
            for trans_id in trans_ids:
                cursor.execute("UPDATE trans_fact SET balance = %s WHERE trans_id = %s;", (BASE, trans_id))
            conn.commit()

def new_result():
    return {"before": None, "after": None, "wait_ms": None, "error": None}

def read_twice(cursor, trans_id, results):
    try:
        results["before"], results["wait_ms"] = read_balance(cursor, trans_id)
        time.sleep(SLEEP)
        results["after"], _ = read_balance(cursor, trans_id)
    except Exception as e:
        results["error"] = f"ERROR: {e}"

def write_to_balance(cursor, conn, results):
    try:
        add_to_balance(cursor, 1)
        time.sleep(SLEEP)          # keep the write uncommitted while T1 reads
        conn.commit()
        replicate_to_node2()
    except Exception as e:
        results["error"] = f"ERROR: {e}"

def locked_write(cursor, conn, barrier, results):
    try:
        barrier.wait(timeout=10)
        results["before"], results["wait_ms"] = read_balance(cursor, 1, for_update=True)  # 2nd writer blocks here
        add_to_balance(cursor, 1)
        time.sleep(SLEEP)          # hold the row lock so the other writer's wait is measurable
        conn.commit()
        replicate_to_node2()
    except Exception as e:
        results["error"] = f"ERROR: {e}"

# ----------------------------------------------
# Classifiers
# ----------------------------------------------
def classify_read_read(t1, t2):
    values = [t1["before"], t1["after"], t2["before"], t2["after"]]
    return "CONSISTENT_READ" if None not in values and len(set(values)) == 1 else "INCONSISTENT_READ"

def classify_read_write(t1):
    before, after = t1["before"], t1["after"]
    if before == ONE_WRITE and after == ONE_WRITE:
        return "T1_CONSISTENT_BLOCK" if t1["wait_ms"] >= BLOCKED_THRESHOLD_MS else "DIRTY_READ"
    if before == BASE and after == BASE:
        return "T1_CONSISTENT"
    if before == BASE and after == ONE_WRITE:
        return "NON_REPEATABLE_READ"
    return "UNEXPECTED"

def classify_write_write(final1, final2):
    return "NO_LOST_UPDATE" if final1 == TWO_WRITES and final2 == TWO_WRITES else "LOST_UPDATE_OR_INCONSISTENT"

def make_row(t1, wait_ms, outcome, final1=None, final2=None):
    return {
        "t1_read_before": t1["before"], "t1_read_after": t1["after"], "lock_wait_ms": wait_ms,
        "final_node1_bal": final1, "final_frag_bal": final2, "outcome": outcome,
    }

# ----------------------------------------------
# Simulations (each returns one row dict)
# ----------------------------------------------
def simulate_read_read(level):
    t1_res, t2_res = new_result(), new_result()
    with open_session(1, level) as (_, cursor1), open_session(3, level) as (_, cursor2):
        t1 = threading.Thread(target=read_twice, args=(cursor1, 8, t1_res))
        t2 = threading.Thread(target=read_twice, args=(cursor2, 8, t2_res))
        t1.start()
        time.sleep(READ_DELAY)
        t2.start()
        t1.join()
        t2.join()

    outcome = t1_res["error"] or t2_res["error"] or classify_read_read(t1_res, t2_res)
    return make_row(t1_res, t1_res["wait_ms"], outcome)

def simulate_read_write(level):
    t1_res, t2_res = new_result(), new_result()
    with open_session(1, level) as (_, cursor1), open_session(1, level) as (conn2, cursor2):
        t1 = threading.Thread(target=read_twice, args=(cursor1, 1, t1_res))
        t2 = threading.Thread(target=write_to_balance, args=(cursor2, conn2, t2_res))
        t2.start()
        time.sleep(WRITE_DELAY)
        t1.start()
        t1.join()
        t2.join()

    final1, final2 = read_final_balances()
    outcome = t1_res["error"] or t2_res["error"] or classify_read_write(t1_res)
    return make_row(t1_res, t1_res["wait_ms"], outcome, final1, final2)

def simulate_write_write(level):
    t1_res, t2_res = new_result(), new_result()
    barrier = threading.Barrier(2)
    with open_session(1, level) as (conn1, cursor1), open_session(1, level) as (conn2, cursor2):
        t1 = threading.Thread(target=locked_write, args=(cursor1, conn1, barrier, t1_res))
        t2 = threading.Thread(target=locked_write, args=(cursor2, conn2, barrier, t2_res))
        t1.start()
        t2.start()
        t1.join()
        t2.join()

    final1, final2 = read_final_balances()
    outcome = t1_res["error"] or t2_res["error"] or classify_write_write(final1, final2)
    second = max((t1_res, t2_res), key=lambda r: r["wait_ms"] or 0)   # whichever writer waited on the lock
    return make_row(second, second["wait_ms"], outcome, final1, final2)

# ----------------------------------------------
# Runner + CSV
# ----------------------------------------------
def run_experiment(title, case_id, simulate):
    print("=" * 68)
    print(title)
    print("=" * 68)
    trial = 1
    for level in ISOLATION_LEVELS:
        for _ in range(TRIALS_PER_LEVEL):
            reset_experiment_data()
            row = simulate(level)
            row.update(trial=trial, isolation_level=level, case_id=case_id)
            wait = f"{row['lock_wait_ms']:>6.1f}" if row["lock_wait_ms"] is not None else "   N/A"
            results.append(row)
            print(f"  trial {trial:>2} | {level:<16} | wait {wait} ms | {row['outcome']}")
            trial += 1

def run_concurrent_read_experiment():
    run_experiment("Concurrent Read Experiment", 1, simulate_read_read)

def run_concurrent_read_write_experiment():
    run_experiment("Concurrent Read and Write Experiment", 2, simulate_read_write)

def run_concurrent_write_experiment():
    run_experiment("Concurrent Write Experiment", 3, simulate_write_write)

def write_results_csv(filename):
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    path = RESULTS_DIR / filename
    with open(path, mode="w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(results)
    results.clear()
    print(f"Data successfully written to {path}")

EXPERIMENTS = [
    (run_concurrent_read_experiment, "read_read_results_log.csv"),
    (run_concurrent_read_write_experiment, "read_write_results_log.csv"),
    (run_concurrent_write_experiment, "write_write_results_log.csv"),
]

if __name__ == "__main__":
    for runner, csv_name in EXPERIMENTS:
        runner()
        write_results_csv(csv_name)