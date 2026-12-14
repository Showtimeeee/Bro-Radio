# 📻 Winamp-Style Web Radio Player 🔊

<img width="555" height="733" alt="Снимок экрана (190)" src="https://github.com/user-attachments/assets/b2d8fb69-dbf9-4630-b2bc-c842042c2cf1" />

---

🌐 **Live:** [https://bro-radio.tuqo.app/](https://bro-radio.tuqo.app/)


## ✨ Особенности

- Интерфейс в стиле Winamp 5.666
- Поддержка потокового радио (MP3/AAC)
- Поиск по станциям
- Избранные станции
- История прослушивания
- 6 цветовых тем (кнопка в заголовке плеера или клавиша `T`)
- Визуализатор-эквалайзер в стиле Winamp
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

