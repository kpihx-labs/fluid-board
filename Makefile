.PHONY: check test dev push

SHELL := /usr/bin/env bash
export PYTHONPATH := src

check: test

test:
	python3 tests/test_bff.py

dev:
	python3 -m fluid_board.server --mock --port 8080

push:
	git push gitlab main
	git push github main
