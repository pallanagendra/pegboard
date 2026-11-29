#!/usr/bin/env python3
"""Prepare the on-device AI models in src/assets/models/.

You only run this when a model changes. The site itself never runs Python: the
prepared files are committed, and the browser downloads them from this site.

What it does for each model:
  1. downloads the original ONNX file from its GitHub release and checks its MD5
  2. stores every large float32 weight as int8 with per-channel scales plus a
     DequantizeLinear node (about a quarter of the size). ONNX Runtime turns these
     back into float32 weights when the model loads (session option
     session.disable_quant_qdq=1), so the model runs at full float32 speed and accuracy
  3. splits the result into parts under 20 MiB (Cloudflare Pages serves files up to 25 MiB)
  4. writes manifest.json with the SHA-256 the browser checks after assembling the parts

Needs: pip install onnx numpy
Usage: python3 scripts/models/prepare.py [--cache DIR] [model ...]
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
import tarfile
import urllib.request

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'src', 'assets', 'models')
PART_SIZE = 20 * 1024 * 1024

SHERPA = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/'
MODELS = {
    'isnet-general-use-1': {
        'label': 'IS-Net general use (background removal)',
        'license': 'Apache-2.0 (DIS / IS-Net by Xuebin Qin et al.)',
        'homepage': 'https://github.com/xuebinqin/DIS',
        'source': 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx',
        'md5': 'fc16ebd8b0c10d971d3513d564d01e29',
        'files': {'model': 'isnet-general-use.onnx'},
        'extra': {'input': 'input_image', 'size': 1024, 'mean': [0.485, 0.456, 0.406], 'std': [1, 1, 1]},
    },
    'whisper-tiny-1': {
        'label': 'Whisper tiny (multilingual speech to text)',
        'license': 'MIT (OpenAI Whisper); ONNX export Apache-2.0 (k2-fsa/sherpa-onnx)',
        'homepage': 'https://github.com/openai/whisper',
        'source': SHERPA + 'sherpa-onnx-whisper-tiny.tar.bz2',
        'archive_dir': 'sherpa-onnx-whisper-tiny',
        'files': {'encoder': 'tiny-encoder.onnx', 'decoder': 'tiny-decoder.onnx'},
        'tokens': 'tiny-tokens.txt',
    },
    'whisper-base-1': {
        'label': 'Whisper base (multilingual speech to text)',
        'license': 'MIT (OpenAI Whisper); ONNX export Apache-2.0 (k2-fsa/sherpa-onnx)',
        'homepage': 'https://github.com/openai/whisper',
        'source': SHERPA + 'sherpa-onnx-whisper-base.tar.bz2',
        'archive_dir': 'sherpa-onnx-whisper-base',
        'files': {'encoder': 'base-encoder.onnx', 'decoder': 'base-decoder.onnx'},
        'tokens': 'base-tokens.txt',
    },
}


def digest(path, algo):
    h = hashlib.new(algo)
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def fetch(url, dest):
    if os.path.exists(dest):
        return dest
    print(f'  downloading {url}')
    tmp = dest + '.part'
    with urllib.request.urlopen(url) as r, open(tmp, 'wb') as f:
        shutil.copyfileobj(r, f)
    os.replace(tmp, dest)
    return dest


def compress(src, dst, min_elems=4096):
    """Weight-only int8: W -> DequantizeLinear(Wq, scale, 0) with one scale per output channel."""
    m = onnx.load(src)
    g = m.graph
    for o in m.opset_import:
        if o.domain in ('', 'ai.onnx') and o.version < 13:
            o.version = 13  # per-axis DequantizeLinear needs opset 13
    consumers = {}
    for n in g.node:
        for name in n.input:
            consumers.setdefault(name, set()).add(n.op_type)
    keep, inits, nodes, before, after = [], [], [], 0, 0
    for t in g.initializer:
        w = numpy_helper.to_array(t)
        before += w.nbytes
        ops = consumers.get(t.name, set())
        if t.data_type != TensorProto.FLOAT or w.size < min_elems or w.ndim < 2 or not ops:
            keep.append(t)
            after += w.nbytes
            continue
        # Conv weights and embedding rows: one scale per row (axis 0). MatMul/Gemm [K, N]: per output column.
        axis = 1 if ops <= {'MatMul', 'Gemm'} and w.ndim == 2 else 0
        reduce = tuple(i for i in range(w.ndim) if i != axis)
        amax = np.abs(w).max(axis=reduce)
        scale = np.where(amax > 0, amax / 127.0, 1.0).astype(np.float32)
        shape = [1] * w.ndim
        shape[axis] = -1
        q = np.clip(np.round(w / scale.reshape(shape)), -127, 127).astype(np.int8)
        zp = np.zeros_like(scale, dtype=np.int8)
        inits += [numpy_helper.from_array(q, t.name + '_q8'), numpy_helper.from_array(scale, t.name + '_q8_scale'), numpy_helper.from_array(zp, t.name + '_q8_zp')]
        nodes.append(helper.make_node('DequantizeLinear', [t.name + '_q8', t.name + '_q8_scale', t.name + '_q8_zp'], [t.name], name=t.name + '_dq', axis=axis))
        after += q.nbytes + scale.nbytes + zp.nbytes
    del g.initializer[:]
    g.initializer.extend(keep + inits)
    old = list(g.node)
    del g.node[:]
    g.node.extend(nodes + old)
    onnx.checker.check_model(m)
    onnx.save(m, dst)
    print(f'  compressed {os.path.basename(src)}: {before / 1e6:.1f} MB -> {after / 1e6:.1f} MB')
    return m


def split(path, folder, key):
    parts = []
    with open(path, 'rb') as f:
        i = 0
        while True:
            block = f.read(PART_SIZE)
            if not block:
                break
            name = f'{key}-{i}.bin'
            with open(os.path.join(folder, name), 'wb') as out:
                out.write(block)
            parts.append(name)
            i += 1
    return {'size': os.path.getsize(path), 'sha256': digest(path, 'sha256'), 'parts': parts}


def whisper_meta(model):
    meta = {p.key: p.value for p in model.metadata_props}
    ints = ['n_mels', 'n_audio_ctx', 'n_text_ctx', 'n_text_state', 'n_text_layer', 'n_vocab', 'sot', 'eot', 'blank_id', 'no_speech', 'transcribe', 'translate', 'sot_prev', 'sot_lm', 'no_timestamps']
    out = {k: int(meta[k]) for k in ints}
    out['multilingual'] = meta['is_multilingual'] == '1'
    out['timestamp_begin'] = out['no_timestamps'] + 1
    out['languages'] = dict(zip(meta['all_language_codes'].split(','), map(int, meta['all_language_tokens'].split(','))))
    out['non_speech_tokens'] = [int(x) for x in meta['non_speech_tokens'].split(',')]
    return out


def prepare(model_id, cache):
    spec = MODELS[model_id]
    print(model_id)
    folder = os.path.join(OUT, model_id)
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    download = fetch(spec['source'], os.path.join(cache, os.path.basename(spec['source'])))
    if spec.get('md5') and digest(download, 'md5') != spec['md5']:
        sys.exit(f'MD5 mismatch for {download}')
    if download.endswith('.tar.bz2'):
        src_dir = os.path.join(cache, spec['archive_dir'])
        if not os.path.isdir(src_dir):
            with tarfile.open(download) as tar:
                tar.extractall(cache, filter='data')
    else:
        src_dir = cache
    manifest = {'id': model_id, 'label': spec['label'], 'license': spec['license'], 'homepage': spec['homepage'], 'source': spec['source'], 'partSize': PART_SIZE, 'files': {}}
    for key, name in spec['files'].items():
        compressed = os.path.join(cache, f'{model_id}-{key}-w8.onnx')
        m = compress(os.path.join(src_dir, name), compressed)
        manifest['files'][key] = split(compressed, folder, key)
        if key == 'encoder':
            manifest['whisper'] = whisper_meta(m)
    if spec.get('tokens'):
        shutil.copy(os.path.join(src_dir, spec['tokens']), os.path.join(folder, 'tokens.txt'))
        manifest['tokens'] = 'tokens.txt'
    if spec.get('extra'):
        manifest.update(spec['extra'])
    with open(os.path.join(folder, 'manifest.json'), 'w') as f:
        json.dump(manifest, f, indent=2)
        f.write('\n')
    total = sum(v['size'] for v in manifest['files'].values())
    print(f'  wrote {folder} ({total / 1e6:.1f} MB)')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--cache', default=os.path.join(ROOT, '.model-cache'))
    p.add_argument('models', nargs='*', default=list(MODELS))
    args = p.parse_args()
    os.makedirs(args.cache, exist_ok=True)
    for mid in args.models:
        prepare(mid, args.cache)
