"""
Write a tiny synthetic DICOM file and a ready-to-send STOW-RS body.

    python make_stow_sample.py            # writes tiny.dcm, stow-body.bin, stow.env

The image is a 64x64 gradient with an obviously fake patient (TUTORIAL^STOW,
PatientID TUTORIAL-STOW) and fresh UIDs every run, so it can never collide with
or be mistaken for a real study. Nothing is downloaded. Needs pydicom 3 or
later (`pip install "pydicom>=3"`); no numpy.

stow-body.bin is the multipart/related body that 03-stow-upload.hurl sends:

    --<BOUNDARY>
    Content-Type: application/dicom

    <tiny.dcm bytes>
    --<BOUNDARY>--

stow.env holds the new study UID and the boundary, for hurl --variables-file.
"""

import argparse
import datetime
from pathlib import Path

from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, SecondaryCaptureImageStorage, generate_uid

BOUNDARY = "WINTEHRTUTORIALBOUNDARY"
PATIENT_NAME = "TUTORIAL^STOW"
PATIENT_ID = "TUTORIAL-STOW"
SIZE = 64


def build_dataset() -> FileDataset:
    """A 64x64, 8-bit, MONOCHROME2 secondary capture with fresh UIDs."""
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = SecondaryCaptureImageStorage
    meta.MediaStorageSOPInstanceUID = generate_uid()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian

    ds = FileDataset("tiny.dcm", {}, file_meta=meta, preamble=b"\0" * 128)
    now = datetime.datetime.now()
    ds.SOPClassUID = meta.MediaStorageSOPClassUID
    ds.SOPInstanceUID = meta.MediaStorageSOPInstanceUID
    ds.StudyInstanceUID = generate_uid()
    ds.SeriesInstanceUID = generate_uid()
    ds.PatientName = PATIENT_NAME
    ds.PatientID = PATIENT_ID
    ds.PatientBirthDate = "19700101"
    ds.PatientSex = "O"
    ds.StudyDate = now.strftime("%Y%m%d")
    ds.StudyTime = now.strftime("%H%M%S")
    ds.StudyDescription = "WintEHR tutorial STOW sample (synthetic)"
    ds.StudyID = "1"
    ds.AccessionNumber = ""
    ds.ReferringPhysicianName = ""
    ds.Modality = "OT"
    ds.ConversionType = "WSD"
    ds.SeriesNumber = 1
    ds.InstanceNumber = 1

    # A diagonal gradient, 0 to 252: pixel (r, c) is 2 * (r + c).
    pixels = bytes(2 * (r + c) for r in range(SIZE) for c in range(SIZE))
    ds.Rows, ds.Columns = SIZE, SIZE
    ds.SamplesPerPixel = 1
    ds.PhotometricInterpretation = "MONOCHROME2"
    ds.BitsAllocated = 8
    ds.BitsStored = 8
    ds.HighBit = 7
    ds.PixelRepresentation = 0
    ds.PixelData = pixels
    return ds


def stow_body(dicom_bytes: bytes, boundary: str = BOUNDARY) -> bytes:
    """Wrap one DICOM file in a multipart/related body (CRLF line breaks)."""
    return (
        f"--{boundary}\r\n".encode()
        + b"Content-Type: application/dicom\r\n\r\n"
        + dicom_bytes
        + f"\r\n--{boundary}--\r\n".encode()
    )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--out", type=Path, default=Path(__file__).resolve().parent,
                        help="folder to write into (default: next to this script)")
    args = parser.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)

    ds = build_dataset()
    dcm_path = args.out / "tiny.dcm"
    ds.save_as(dcm_path, enforce_file_format=True)
    data = dcm_path.read_bytes()

    (args.out / "stow-body.bin").write_bytes(stow_body(data))
    (args.out / "stow.env").write_text(
        f"stow_study_uid={ds.StudyInstanceUID}\nstow_boundary={BOUNDARY}\n", encoding="utf-8"
    )
    print(f"Wrote tiny.dcm, stow-body.bin and stow.env in {args.out}")
    print(f"StudyInstanceUID: {ds.StudyInstanceUID}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
