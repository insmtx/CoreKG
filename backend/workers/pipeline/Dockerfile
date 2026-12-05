# CoreKG V3 Pipeline — 文档解析 worker 镜像。
# 构建参数允许用镜像源替代 docker.io。
ARG PYTHON_IMAGE=python:3.10
FROM ${PYTHON_IMAGE}

ENV PYTHONUNBUFFERED=1

WORKDIR /app

# 先装依赖以利用镜像层缓存
COPY requirements.txt requirements_analyser.txt ./
RUN pip install --no-cache-dir -r requirements_analyser.txt

# 拷贝全部源码（doc_worker_main.py / corekg_analyser / config）
COPY . .

CMD [ "python", "doc_worker_main.py" ]
