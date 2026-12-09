import asyncio
import sys

from .worker import main

sys.exit(asyncio.run(main()))
