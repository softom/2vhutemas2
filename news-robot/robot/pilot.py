"""Утверждённый пилот. Действующие sources.yaml и решения об источниках ведутся независимо."""

from uuid import NAMESPACE_URL, uuid5

ARCH = "00bad958-ec67-5a13-a6fd-6dd35f891ef8"
SOFT = "9117a9a7-5c3d-5c12-9166-2bf629d17c12"
SCI = "a3d47d57-d5e8-5adc-86c9-0b6a53b42a9a"
COMPETITION = "88581555-2a26-5a0a-8183-637999ccf6f0"

CHANNELS = {
    "wowhaus": ARCH,
    "stroygaz": ARCH,
    "dezeen-architecture": ARCH,
    "blender": SOFT,
    "aecmag": SOFT,
    "cadmaster": SOFT,
    "openalex:2095-2635": SCI,
    "openalex:0926-5805": SCI,
    "academia-atom": SCI,
    "baikal-atom": SCI,
    "modern-construction": SCI,
}


# Historical categories remain available to existing Findings and Signals.
ACTIVE_CHANNELS = tuple(k for k in CHANNELS if k not in {"wowhaus", "modern-construction"})


def source_uid(channel):
    return str(uuid5(NAMESPACE_URL, "https://2vhutemas.ru/news/sources/" + channel))


BY_UID = {source_uid(channel): channel for channel in CHANNELS}
