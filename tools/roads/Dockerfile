FROM python:3.13-slim
WORKDIR /tools
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY build_roads.py .
ENTRYPOINT ["python", "-u", "build_roads.py"]
