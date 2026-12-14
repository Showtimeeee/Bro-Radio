# 📻 Winamp-Style Web Radio Player 🔊

<img width="607" height="844" alt="Снимок экрана (233)" src="https://github.com/user-attachments/assets/918bd0fa-5fe5-47c5-a737-2f27766db5c4" />

---

🌐 **Live:** [https://bro-radio.tuqo.app/](https://bro-radio.tuqo.app/)


## ✨ Особенности

- Интерфейс в стиле Winamp 5.666
- Поддержка потокового радио (MP3/AAC)
- Поиск по станциям
- Избранные станции
- 6 цветовых тем
- Визуализатор-эквалайзер
- Фоновое воспроизведение, в том числе при заблокированном экране
- Автовосстановление потока при обрыве связи
- Отображение битрейта
- Кэширование станций
- Горячие клавиши
- Поддержка мобильных устройств



## Локальный запуск
```bash
# Клонировать репозиторий
git clone https://github.com/yourusername/bro-radio.git

# Перейти в директорию проекта
cd bro-radio

# Открыть index.html в браузере
# Или запустить локальный сервер:
python server.py 8080

# Без server.py:
python -m http.server 8080

# Или использовать Live Server:
npm install -g live-server
live-server

