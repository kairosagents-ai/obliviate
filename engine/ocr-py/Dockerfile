FROM public.ecr.aws/lambda/python:3.12
COPY requirements.txt ${LAMBDA_TASK_ROOT}/
RUN pip install --no-cache-dir -r ${LAMBDA_TASK_ROOT}/requirements.txt
COPY worker.py handler.py ${LAMBDA_TASK_ROOT}/
RUN cd ${LAMBDA_TASK_ROOT} && HOME=/tmp python -c "from rapidocr import RapidOCR; from importlib.metadata import version; RapidOCR(); print('rapidocr', version('rapidocr'), 'onnxruntime', version('onnxruntime'))"
CMD ["handler.handler"]
