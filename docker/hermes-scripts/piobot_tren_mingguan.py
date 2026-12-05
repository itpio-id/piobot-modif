"""Tiap Senin 07.00 WIB: picu n8n 'PioStudio · Riset Tren Mingguan' untuk membuka tiket PSDraft mode tren.

Router Tiket mengerjakannya (PSDraft meriset tren lewat Apify), lalu PioBot mengabari Owner/PioCheck saat draf siap.
"""
import sys
sys.path.insert(0, "/opt/data/scripts")
from piobot_common import trigger_n8n

trigger_n8n("piostudio-tren")
