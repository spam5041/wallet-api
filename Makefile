.PHONY: up down
up:
	docker compose up --build $(if $(filter yes,$(background)),-d)
down:
	docker compose down
