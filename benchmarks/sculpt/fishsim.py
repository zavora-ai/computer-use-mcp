"""List FishSim USDZ specimens or fetch just one member of the original CC0 FishSim V2 archive."""
import argparse
import io
from pathlib import Path
import urllib.request
import zipfile

URL = "https://dataverse.no/api/access/datafile/296321"
SIZE = 1645663897  # V2 Fishsim.zip, DOI 10.18710/OY9QWA


class Archive(io.RawIOBase):
    def __init__(self):
        self.offset = 0

    def tell(self):
        return self.offset

    def seekable(self):
        return True

    def seek(self, pos, whence=0):
        new = (0, self.offset, SIZE)[whence] + pos
        if new < 0:
            raise OSError("negative archive offset")
        self.offset = new
        return new

    def read(self, count=-1):
        length = SIZE-self.offset if count < 0 else min(count, SIZE-self.offset)
        if length <= 0:
            return b""
        if length > 48 * 1024**2:
            raise ValueError("Requested ZIP member or directory exceeds the per-read limit")
        end = self.offset + length - 1
        req = urllib.request.Request(URL, headers={"Range": f"bytes={self.offset}-{end}", "Accept-Encoding": "identity"})
        with urllib.request.urlopen(req, timeout=45) as response:
            if response.status != 206 or response.headers.get("Content-Range") != f"bytes {self.offset}-{end}/{SIZE}":
                raise OSError("Server did not supply the requested V2 byte range. Use a local FishSim archive.")
            data = response.read(length)
        if len(data) != length:
            raise OSError("Incomplete ZIP range")
        self.offset += length
        return data


parser = argparse.ArgumentParser()
parser.add_argument("--archive", type=Path, help="An already downloaded V2 archive")
parser.add_argument("--member", help="Exact member name from the listing")
parser.add_argument("--output", type=Path)
args = parser.parse_args()
with zipfile.ZipFile(args.archive or Archive()) as archive:
    files = [i for i in archive.infolist() if i.filename.lower().endswith(".usdz") and "__MACOSX" not in i.filename]
    if not args.member:
        for info in files:
            print(info.filename)
    else:
        if not args.output or args.member not in [f.filename for f in files]:
            parser.error("Pass a listed USDZ member and a new output path.")
        # One member per range rather than one HTTP request per decompressor chunk.
        with archive.open(args.member) as stream:
            data = stream.read(48*1024**2+1)
        if len(data) != archive.getinfo(args.member).file_size or len(data) > 48*1024**2:
            raise ValueError("Unexpected decompressed size")
        with args.output.open("xb") as dest:
            dest.write(data)
