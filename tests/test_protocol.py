import json

import pytest
from pydantic import ValidationError

from receiva.dataset import generate, packets_from_frame
from receiva.protocol import (
    ReceivablePacket,
    UnderwritingQuote,
    UnderwritingSynapse,
    canonical_json,
    quote_commitment,
)


def _packet():
    return ReceivablePacket(**packets_from_frame(generate().head(1))[0])


def _quote(**kw):
    base = dict(packet_id="rcv_000001", default_probability=0.12, expected_days_to_pay=44.0,
                fair_discount_bps=180.0, ci_low=0.08, ci_high=0.17, model_commitment_hash="abc")
    base.update(kw)
    return UnderwritingQuote(**base)


def test_synapse_roundtrip_serialization():
    syn = UnderwritingSynapse(round_id="rnd_1", phase="commit", packets=[_packet()])
    body = syn.request_body()
    back = UnderwritingSynapse.from_request_body(body)
    assert back.round_id == "rnd_1"
    assert back.packets[0] == syn.packets[0]
    assert back.request_body() == body  # canonical bytes are stable
    assert canonical_json(json.loads(body)) == body


def test_quote_bounds_enforced():
    with pytest.raises(ValidationError):
        _quote(default_probability=1.2)
    with pytest.raises(ValidationError):
        _quote(ci_low=0.5)  # interval must contain the probability


def test_packet_validation():
    p = _packet().model_dump()
    p["sector"] = "unknown_sector"
    with pytest.raises(ValidationError):
        ReceivablePacket(**p)
    p = _packet().model_dump()
    p["aging_90_plus"] = 0.9
    with pytest.raises(ValidationError):
        ReceivablePacket(**p)


def test_commit_reveal_binding():
    q = _quote()
    c = quote_commitment("rnd_1", q, "nonce")
    assert c == quote_commitment("rnd_1", q, "nonce")
    assert c != quote_commitment("rnd_2", q, "nonce")
    assert c != quote_commitment("rnd_1", q, "other")
    tampered = _quote(default_probability=0.13)
    assert c != quote_commitment("rnd_1", tampered, "nonce")
