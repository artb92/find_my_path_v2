FROM python:3.13-slim
# osmium reads OpenStreetMap files with the system's expat, which the slim image leaves out.
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
WORKDIR /tools
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN python -c "import osmium, scipy.spatial"
COPY build_places.py cycling.json ./
ENTRYPOINT ["python", "-u", "build_places.py"]
