#pragma once
#include "CoreMinimal.h"
#include "Rules/LLLamps.h"
#include "Rules/LLRaid.h"

/**
 * G4 첫 고리의 규칙. 길 넷(북 종마루, 동 버들밭, 남 여울 나루, 서 바늘솔 숲), 이레, 기둥과 기름, 빈것 둘, 소은의 목소리.
 * 액터, 시간, 렌더링을 모른다. 명령은 될 때만 상태를 바꾸고, 안 되면 false 를 돌려주며 아무것도 건드리지 않는다.
 * 기름 수치는 Emberstead/tools/lamp_model.py 와 같다: 주점 2병, 200m 한 구간 1병, 혼기름 9병.
 */
class FLLRing
{
public:
	enum : int32 { N, E, S, W };
	static constexpr int32 Roads = 4, Slots = 16, PerSeg = 4, CartMax = 8, Days = 7;
	static constexpr int32 StartPosts = 10, DayPosts = 8, TimberPosts = 4;
	static constexpr int32 StartOil = 6, BaseOil = 6, TradeOil = 3, FoodOil = 1, TavernOil = 2, SoulOil = 9;
	static constexpr int32 Rest = 3, RestHerbs = 2, CallsNeeded = 2, Items = 3;
	static constexpr float Gap = 5000;                        // 등 사이 50m
	static float Spot(int32 I) { return Gap * (I + 1); }
	/** 이 자리부터는 그 구역의 놀이를 끝내야 세운다. 북쪽은 종이 울릴 때만 세운다. */
	static int32 Gate(int32 R);
	static const TCHAR* Key(int32 R);                         // N E S W
	static FString Ko(int32 R);                               // 북쪽 종마루 ...
	static FString Short(int32 R);                            // 북 동 남 서

	enum class ENight : uint8 { None, Hollow0, Hollow1, Soeun, Knock, Alone, End };
	enum class EAnswer : uint8 { True, Again, Fake };

	struct FRoad
	{
		TArray<ELLLamp> State;
		bool bMet = false;          // 그 구역의 놀이를 끝내고 사람을 만났다
		bool bJoined = false;       // 한 번이라도 이어졌다: 도움을 계속 받는다
		bool bTonight = false;      // 오늘 밤 켠다
	};
	struct FHollow
	{
		FString Who;
		int32 Road = 0, Night = 0, Stripped = 0;
		ELLFate Fate = ELLFate::None;
		TArray<FString> Facts, Answered;
	};
	struct FVoice { bool bReal = false, bGone = false; TSet<FString> Asked; };

	FLLRing();

	// 기둥
	bool Load();                         // 마당 더미에서 수레를 채운다
	bool Take();                         // 수레 -> 어깨
	bool PutBack();
	int32 Next(int32 R) const;           // 세우거나 불을 붙일 첫 자리. 다 섰으면 Slots
	int32 Built(int32 R) const;          // 선 기둥 수
	bool IsComplete(int32 R) const { return Built(R) == Slots; }
	bool NeedsPlay(int32 R, int32 Slot) const { return Slot >= Gate(R); }
	bool Plant(int32 R, bool bPlayOk);   // 막힌 자리는 bPlayOk 일 때만
	bool Light(int32 R);
	int32 Count(int32 R, ELLLamp S) const;

	// 해 질 녘
	int32 Cost(int32 R) const;           // 기둥이 선 200m 구간 수
	int32 NightCost() const;             // 주점과 오늘 밤 켤 길
	bool Toggle(int32 R);                // 기름이 모자라면 켜지 않는다
	TArray<int32> Dusk();                // 켜고, 새로 이어진 길을 돌려준다
	bool IsOpen(int32 R) const { return IsComplete(R) && Road[R].bTonight && Road[R].bMet; }   // 오늘 밤 이어졌다
	void Meet(int32 R);

	// 아침
	TArray<int32> Morning();             // 날을 넘긴다. 무너진 길을 돌려준다
	int32 Workers() const;
	int32 Income() const;
	int32 PostsToday() const;

	// 사람
	void Returned(const FString& Who);   // 데려왔다. 누워 지낸 뒤 일한다
	bool IsHome(const FString& Who) const { return Resting.Contains(Who); }
	bool IsUp(const FString& Who) const { const int32* D = Resting.Find(Who); return D && *D <= 0; }
	void Hear(const FString& Fact) { if (!Fact.IsEmpty() && !Known.Contains(Fact)) { Known.Add(Fact); Log(TEXT("hear_fact"), Fact); } }

	// 빈것
	ENight Tonight() const;              // 오늘 밤 일어날 일
	FHollow* HollowTonight();
	bool Strip(FHollow& H);
	bool IsWeak(const FHollow& H) const { return H.Stripped >= Items; }
	TArray<FString> CallsLeft(const FHollow& H) const;
	bool Call(FHollow& H, const FString& Fact);
	bool HasAnswered(const FHollow& H) const { return H.Answered.Num() >= CallsNeeded; }
	bool Burn(FHollow& H);
	bool Bring(FHollow& H);
	bool Leave(FHollow& H, bool bFell);

	// 소은의 목소리 (G0 부르기)
	void StartVoices(int32 Seed);
	EAnswer Ask(int32 V, const FString& Fact, bool bPublic);
	bool Hand(int32 V);                  // 사람이면 참
	void Repel(int32 V);
	TArray<FString> SoeunCalls(const TSet<FString>& Public) const;   // 수첩에 적힌, 소은에게 물을 말
	void Alone();                        // 누리가 혼자 갔다

	// 거미와 장날
	void RaidDone(int32 Road, const FLLRaid& Raid);
	int32 SpiderOn() const;              // 거미가 남아 상인이 피하는 길. 없으면 -1
	bool Opens(int32 R) const { return IsOpen(R) && SpiderOn() != R; }

	FString OrderText() const;           // 등을 세운 순서를 줄여 적는다: 서4 동8 ...
	void Log(const FString& Kind, const FString& Detail = FString());

	int32 Day = 1, Stock = StartPosts, Cart = 0, Oil = StartOil, Seed = 0;
	bool bShoulder = false;
	FRoad Road[Roads];
	TArray<FString> Order;               // 기둥을 세운 길: N E S W
	TMap<FString, int32> Resting;        // 돌아온 사람: 남은 누워 지낼 날
	TArray<FString> Known;
	FHollow Hollows[2];
	TArray<FVoice> Voices;
	TSet<FString> Leaked;                // 어둠 속에서 사람이 크게 대답한 말
	FString Soeun = TEXT("dark");        // dark | home | alone
	int32 SoeunTries = 0, SpiderRoad = -1;
	ELLSpider Spider = ELLSpider::Loose;
	bool bRaided = false;
	TArray<FString> Journal;
	double Clock = 0;

	FString ToString() const;
	bool FromString(const FString& Text, FString& OutError);
	static FString SavePath();
	bool Write() const;
	static bool Read(FLLRing& Out, FString& OutError);
	static void Remove();
	static int32 PeekDay();              // 저장이 없거나 읽을 수 없으면 0
};
