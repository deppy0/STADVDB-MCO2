import os
from pathlib import Path
from dotenv import load_dotenv
from mysql.connector import pooling

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = BASE_DIR / "server" / ".env"

if not ENV_PATH.exists():
    raise FileNotFoundError(f".env file not found at: {ENV_PATH}")

load_dotenv(dotenv_path=ENV_PATH)

NODE_HOST = os.getenv("NODE_HOST")
MYSQL_USER = os.getenv("MYSQL_USER")
MYSQL_PASSWORD = os.getenv("MYSQL_PASSWORD")
DB_NAME = os.getenv("DB_NAME")

def make_pool(node_id: int):
    port = os.getenv(f"NODE{node_id}_PORT")
    if not port:
        raise ValueError(f"NODE{node_id}_PORT is missing in {ENV_PATH}")

    return pooling.MySQLConnectionPool(
        pool_name=f"node{node_id}_pool",
        pool_size=10,
        host=NODE_HOST,
        port=int(port),
        user=MYSQL_USER,
        password=MYSQL_PASSWORD,
        database=DB_NAME,
        autocommit=False,  # threads can control COMMIT/ROLLBACK explicitly
    )

pools = {
    1: make_pool(1),
    2: make_pool(2),
    3: make_pool(3),
}

def test_connections():
    for node_id, pool in pools.items():
        conn = pool.get_connection()
        cursor = conn.cursor(dictionary=True)  # Use dictionary=True to get column names
        try:
            cursor.execute("SELECT * FROM trans_fact LIMIT 1;")  # Replace 'your_table_name' with your table name
            row = cursor.fetchone()
            if row:
                print(f"Node {node_id} -> Row: {row}")
            else:
                print(f"Node {node_id} -> No data found.")
        finally:
            cursor.close()
            conn.close()

if __name__ == "__main__":
    test_connections()