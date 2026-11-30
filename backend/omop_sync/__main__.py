from .worker import main
import asyncio, sys

sys.exit(asyncio.run(main()))
