"""Tiap hari 08.00 WIB: picu n8n 'PioBot · Autopilot'. Senin/Rabu/Jumat PioStudio, Selasa/Kamis PioLearn.

n8n membuka tiket otomatis (bila belum ada 2 tiket otomatis jenis itu yang masih terbuka), Router Tiket
mengerjakannya, lalu PioBot mengabari Owner/PioCheck lewat notifikasi HP saat draf siap atau agen bertanya.
"""
import sys
sys.path.insert(0, "/opt/data/scripts")
from piobot_common import trigger_n8n

trigger_n8n("pio-autopilot")
