FROM python:3.12-alpine
WORKDIR /app
COPY src/fluid_board /app/fluid_board
COPY www /app/www
ENV PYTHONPATH=/app
ENV PYTHONUNBUFFERED=1
ENV FLUID_BOARD_WWW=/app/www
ENV FLUID_BOARD_DATA_DIR=/data
ENV FLUID_BOARD_PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=2)"
CMD ["python3", "-m", "fluid_board.server"]
