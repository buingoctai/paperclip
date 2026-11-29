# shared by docker/scripts/*.sh
DOCKER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$DOCKER_DIR/.env.prod}"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$DOCKER_DIR/docker-compose.prod.yml")
[ -n "${COMPOSE_EXTRA:-}" ] && COMPOSE+=(-f "$COMPOSE_EXTRA")
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE" >&2; exit 1; }
